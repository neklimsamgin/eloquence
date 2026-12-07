/**
 * Smoke-test the local ASR stage (faster-whisper) on any audio file.
 * Replaces the old z-ai SDK test script — no credentials, no network.
 *
 * Runs the same two commands the production orchestrator uses:
 *   main.py prep        (VAD regions)
 *   main.py transcribe  (faster-whisper -> region_NNN.txt)
 * and prints each region transcript plus the asr_meta summary.
 *
 * Usage: node scripts/test_asr.mjs <audiofile> [language]
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const audio = process.argv[2];
if (!audio || !fs.existsSync(audio)) {
  console.error("usage: node scripts/test_asr.mjs <audiofile> [language]");
  process.exit(1);
}
const language = process.argv[3] || "";

const PROJECT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const MAIN = path.join(PROJECT, "scripts", "phonetics", "main.py");

function pythonBin() {
  const candidates = [
    process.env.PHONETICS_PYTHON || "",
    path.join(PROJECT, ".venv", "bin", "python"),
    "/home/z/.venv/bin/python",
    "python3",
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return "python3";
}

const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "asrtest-"));
const wav = path.join(workdir, "audio.wav");

// convert to 16 kHz mono like the pipeline does
const ff = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", audio, "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", wav], { stdio: "inherit" });
if (ff.status !== 0) { console.error("ffmpeg failed"); process.exit(1); }

function runPy(args) {
  const res = spawnSync(pythonBin(), [MAIN, ...args], {
    cwd: PROJECT,
    stdio: ["ignore", "pipe", "inherit"],
    env: process.env,
  });
  if (res.status !== 0) { console.error(`${args[0]} failed`); process.exit(1); }
  return res.stdout.toString().trim();
}

console.log("prep:", runPy(["prep", "--workdir", workdir, "--audio", wav]));
const trArgs = ["transcribe", "--workdir", workdir];
if (language) trArgs.push("--language", language);
console.log("transcribe:", runPy(trArgs));

const regions = JSON.parse(fs.readFileSync(path.join(workdir, "regions.json"), "utf-8")).regions;
for (const r of regions) {
  const txt = fs.readFileSync(path.join(workdir, `region_${String(r.index).padStart(3, "0")}.txt`), "utf-8").trim();
  console.log(`region ${r.index} [${r.start.toFixed(2)}-${r.end.toFixed(2)}s]: ${txt || "(empty)"}`);
}
try {
  const meta = JSON.parse(fs.readFileSync(path.join(workdir, "asr_meta.json"), "utf-8"));
  console.log(`model=${meta.model} lang=${meta.language.resolved} wall=${meta.wallSec}s rtf=${meta.realTimeFactor} rss=${meta.peakRssMb}MB`);
} catch {}
fs.rmSync(workdir, { recursive: true, force: true });
