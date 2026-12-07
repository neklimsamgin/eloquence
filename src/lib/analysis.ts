/**
 * Server-side helpers for managing analyses: paths, pipeline spawning,
 * status syncing between the database and on-disk progress, and on-demand
 * figure rendering.
 */

import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { db } from "@/lib/db";

/** Root of the app tree (scripts/, data/, db/, runtime/).
 *
 *  - dev / docker: the project dir (process.cwd())
 *  - desktop app (Electron): the launcher sets PHONETISCOPE_ROOT to
 *    resources/app, because the Next standalone server.js chdirs into its
 *    own directory, which would break every cwd-based path. */
export const PROJECT_ROOT =
  process.env.PHONETISCOPE_ROOT || process.cwd();
/** Per-analysis data dir; overridable for desktop installs where the app
 *  directory itself is read-only (models/db/data then live in %APPDATA%). */
export const DATA_DIR =
  process.env.PHONETISCOPE_DATA_DIR || path.join(PROJECT_ROOT, "data", "analyses");
export const SCRIPTS_DIR = path.join(PROJECT_ROOT, "scripts");
export const PHONETICS_DIR = path.join(SCRIPTS_DIR, "phonetics");
export const MAX_AUDIO_SEC = 180;

export type Progress = {
  stage: string;
  progress: number;
  detail?: string;
  ts?: string;
};

export function analysisDir(id: string) {
  return path.join(DATA_DIR, id);
}

/** Build a candidate path behind a function boundary so bundlers (Turbopack)
 *  cannot statically fold it into a file-asset reference (the .venv symlink
 *  points outside the project root, which breaks static resolution). */
function candidatePath(...parts: string[]): string {
  return path.join(...parts);
}

export function pythonBin(): string {
  const candidates = [
    process.env.PHONETICS_PYTHON || "", // explicit override wins (ops escape hatch)
    process.platform === "win32"
      ? candidatePath(PROJECT_ROOT, "runtime", "python", "python.exe") // desktop bundle
      : "",
    candidatePath(PROJECT_ROOT, ".venv", "bin", "python"),
    "/home/z/.venv/bin/python", // platform python runtime (has soundfile; torch varies)
    "python3",
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "python3";
}

export function pythonEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HF_HOME: process.env.HF_HOME || path.join(PROJECT_ROOT, ".cache", "huggingface"),
  };
}

export function readProgress(id: string): Progress | null {
  try {
    const p = path.join(analysisDir(id), "progress.json");
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

export function readAnalysisJson(id: string): Record<string, unknown> | null {
  try {
    const p = path.join(analysisDir(id), "analysis.json");
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

/** Join path segments behind a function boundary so bundlers (Turbopack)
 *  cannot statically fold the result into an import-like resolution. */
function scriptPath(...parts: string[]): string {
  return path.join(...parts);
}

/** Spawn the orchestrator detached from the request lifecycle.
 *  ``language`` (optional): ISO-639-1 code for the local ASR stage, or empty
 *  for auto-detection (see scripts/phonetics/asr_whisper.py). */
export function spawnOrchestrator(
  id: string,
  inputFile: string,
  formantMax: number,
  language = ""
) {
  const logFd = fs.openSync(path.join(analysisDir(id), "orchestrator.log"), "a");
  const argv = [scriptPath(SCRIPTS_DIR, "orchestrate.mjs"), id, inputFile, String(formantMax)];
  if (language) argv.push(language);
  const child = spawn(process.execPath || "node", argv, {
    cwd: PROJECT_ROOT,
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: pythonEnv(),
  });
  child.unref();
}

/** Run a python subcommand and wait for it (used for figures / remeasure). */
export function runPython(args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(pythonBin(), args, { cwd: PHONETICS_DIR, env: pythonEnv() });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new Error("python render timed out"));
    }, timeoutMs);
    p.stdout?.on("data", (d) => (out += d));
    p.stderr?.on("data", (d) => (err += d));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err.slice(-1500) || `python exited ${code}`));
    });
  });
}

/**
 * Short, actionable detail from a failed python run, for API error bodies.
 * A missing module means the analysis venv is broken (e.g. after a sandbox
 * restart) — say so explicitly instead of a generic "failed", so the UI can
 * tell the user exactly what to do instead of looking like a broken feature.
 */
export function pythonErrorDetail(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e || "");
  const missing = msg.match(/No module named '([^']+)'/);
  if (missing) {
    return (
      `the analysis Python environment is missing the "${missing[1]}" package ` +
      `— run \`npm run fix:python\` once to reinstall it (.venv inside the project)`
    );
  }
  if (/python render timed out/.test(msg)) return "the analysis server timed out";
  return msg.replace(/\s+/g, " ").slice(-300);
}

const STALE_MS = 5 * 60 * 1000;

/**
 * Sync DB row with on-disk progress. Returns the freshest status info.
 */
export async function syncAnalysis(id: string) {
  const row = await db.analysis.findUnique({ where: { id } });
  if (!row) return null;
  if (row.status === "done") {
    // data files may have been removed (e.g. stale DB from a previous run)
    if (!fs.existsSync(path.join(analysisDir(id), "analysis.json"))) {
      return await db.analysis.update({
        where: { id },
        data: { status: "error", error: "analysis data is missing (files were removed)" },
      });
    }
    return row;
  }
  if (row.status === "error") return row;

  const dir = analysisDir(id);
  const analysis = readAnalysisJson(id);
  const progress = readProgress(id);
  const doneFile = progress?.stage === "done" && analysis !== null;

  if (doneFile) {
    const stats = (analysis?.stats ?? {}) as Record<string, number | null>;
    return await db.analysis.update({
      where: { id },
      data: {
        status: "done",
        stage: "done",
        progress: 100,
        transcript: (analysis?.transcript as string) ?? "",
        wordCount: (stats?.wordCount as number) ?? null,
        durationSec: (analysis?.durationSec as number) ?? null,
        formantMax: (analysis?.formantMax as number) ?? row.formantMax,
      },
    });
  }

  if (progress?.stage === "error") {
    return await db.analysis.update({
      where: { id },
      data: { status: "error", error: progress.detail || "pipeline failed", progress: 0 },
    });
  }

  // staleness: processing but nothing updated for 5 minutes -> error
  const ts = progress?.ts ? Date.parse(progress.ts) : 0;
  const isStale = Date.now() - ts > STALE_MS;
  const noFiles = !fs.existsSync(dir);
  if ((progress && isStale) || (!progress && Date.now() - row.createdAt.getTime() > STALE_MS) || noFiles) {
    return await db.analysis.update({
      where: { id },
      data: { status: "error", error: "processing interrupted (timed out)" },
    });
  }

  if (progress && row.status !== "processing") {
    return await db.analysis.update({
      where: { id },
      data: { status: "processing", stage: progress.stage, progress: Math.round(progress.progress * 100) },
    });
  }
  if (progress && row.status === "processing" && (row.stage !== progress.stage || row.progress !== Math.round(progress.progress * 100))) {
    return await db.analysis.update({
      where: { id },
      data: { stage: progress.stage, progress: Math.round(progress.progress * 100) },
    });
  }
  return row;
}

/** Serve a figure PNG; renders on demand and caches to figures/. */
export async function getFigure(
  id: string,
  type: "overview" | "word",
  index: number
): Promise<Buffer | null> {
  const dir = analysisDir(id);
  const figdir = path.join(dir, "figures");
  const name = type === "overview" ? "overview.png" : `word_${index}.png`;
  const target = path.join(figdir, name);
  if (fs.existsSync(target)) {
    return fs.readFileSync(target);
  }
  // analysis must exist to render
  if (!fs.existsSync(path.join(dir, "analysis.json"))) return null;
  fs.mkdirSync(figdir, { recursive: true });
  const inFlightKey = `${id}:${name}`;
  figureJobs[inFlightKey] ??= runPython(
    [
      path.join(PHONETICS_DIR, "main.py"), "figure",
      "--analysis-dir", dir, "--type", type,
      "--index", String(index), "--out", target,
    ],
    120_000
  ).finally(() => {
    delete figureJobs[inFlightKey];
  });
  try {
    await figureJobs[inFlightKey];
  } catch {
    return null;
  }
  if (fs.existsSync(target)) return fs.readFileSync(target);
  return null;
}

const figureJobs: Record<string, Promise<unknown>> = {};
