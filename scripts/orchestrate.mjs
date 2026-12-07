/**
 * PhonetiScope pipeline orchestrator.
 *
 * Runs detached from the Next.js request lifecycle:
 *   1. ffmpeg: convert upload -> 16 kHz mono PCM16 audio.wav
 *   2. python `prep`: VAD speech regions + region wav slices
 *   3. python `transcribe`: faster-whisper ASR per region (local, offline,
 *      no credentials — model is pre-baked into the HF cache)
 *   4. python `finish`: espeak G2P -> CTC forced alignment -> Praat
 *      measurements -> analysis.json + figures
 *
 * Usage: node scripts/orchestrate.mjs <analysisId> <inputFile> <formantMax> [language]
 * Progress is written to <workdir>/progress.json for the API to poll.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(__dirname, "..");
// Desktop app: the launcher overrides the analysis data dir when the app
// directory itself is read-only (models/db/data live in %APPDATA% then).
const DATA_DIR = process.env.PHONETISCOPE_DATA_DIR || path.join(PROJECT, "data", "analyses");
const SCRIPTS = path.join(PROJECT, "scripts", "phonetics");

const MAX_DURATION = 180; // seconds

function pythonBin() {
  const candidates = [
    process.env.PHONETICS_PYTHON || "", // explicit override wins (ops escape hatch)
    process.platform === "win32"
      ? path.join(PROJECT, "runtime", "python", "python.exe") // desktop bundle
      : "",
    path.join(PROJECT, ".venv", "bin", "python"),
    "/home/z/.venv/bin/python", // platform python runtime (has soundfile; torch varies)
    "python3",
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "python3";
}

// ffmpeg/ffprobe: bundled runtime on Windows (desktop app), PATH elsewhere
// (dev machines, Docker image).
function mediaBin(name) {
  const envKey = name === "ffmpeg" ? "PHONETICS_FFMPEG" : "PHONETICS_FFPROBE";
  const candidates = [
    process.env[envKey] || "",
    process.platform === "win32" ? path.join(PROJECT, "runtime", "ffmpeg", `${name}.exe`) : "",
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return name; // resolve from PATH
}

function hfHome() {
  return process.env.HF_HOME || path.join(PROJECT, ".cache", "huggingface");
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, {
      cwd: PROJECT,
      env: { ...process.env, HF_HOME: hfHome() },
      ...opts,
    });
    let out = "";
    let err = "";
    if (p.stdout) p.stdout.on("data", (d) => (out += d));
    if (p.stderr) p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-2000)}`));
    });
  });
}

async function main() {
  const [analysisId, inputFile, formantMaxArg, languageArg] = process.argv.slice(2);
  if (!analysisId || !inputFile) {
    throw new Error("usage: orchestrate.mjs <analysisId> <inputFile> [formantMax] [language]");
  }
  const formantMax = String(Number(formantMaxArg) || 5500);
  // explicit language from the request; empty/"auto" means WHISPER_LANGUAGE env
  // (if set) or auto-detection inside the python ASR stage
  const language = (languageArg || "").trim().toLowerCase();
  const workdir = path.join(DATA_DIR, analysisId);
  fs.mkdirSync(workdir, { recursive: true });
  const log = fs.createWriteStream(path.join(workdir, "orchestrator.log"), { flags: "a" });
  const tlog = (...a) => {
    log.write(`[${new Date().toISOString()}] ${a.join(" ")}\n`);
  };

  const writeProgress = (stage, progress, detail = "") => {
    try {
      fs.writeFileSync(
        path.join(workdir, "progress.json"),
        JSON.stringify({ stage, progress: Math.round(progress * 100) / 100, detail, ts: new Date().toISOString() })
      );
    } catch (e) {
      tlog("progress write failed", e.message);
    }
  };

  try {
    tlog("start", analysisId, inputFile);

    // ---- 1. convert to 16 kHz mono wav --------------------------------
    writeProgress("converting", 0.02, "preparing audio");
    const audioWav = path.join(workdir, "audio.wav");
    await run(mediaBin("ffmpeg"), ["-y", "-v", "error", "-i", inputFile, "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", audioWav]);
    // full-quality playback copy (native sample rate) — the 16 kHz analysis
    // file sounds muffled (nothing above 8 kHz), so the player uses this one
    const playbackWav = path.join(workdir, "playback.wav");
    try {
      await run(mediaBin("ffmpeg"), ["-y", "-v", "error", "-i", inputFile, "-ac", "1", "-c:a", "pcm_s16le", playbackWav]);
    } catch (e) {
      tlog("playback.wav conversion failed (player will fall back):", e.message);
    }
    const probe = await run(mediaBin("ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", audioWav]);
    const duration = parseFloat(probe.trim());
    if (!Number.isFinite(duration) || duration <= 0.1) throw new Error("could not read audio duration");
    if (duration > MAX_DURATION) throw new Error(`audio is ${Math.round(duration)}s (max ${MAX_DURATION}s)`);
    tlog("converted", duration + "s");

    // ---- 2. VAD regions ------------------------------------------------
    writeProgress("detecting-speech", 0.05, "voice activity detection");
    await run(pythonBin(), [path.join(SCRIPTS, "main.py"), "prep", "--workdir", workdir, "--audio", audioWav]);
    const regionsJson = JSON.parse(fs.readFileSync(path.join(workdir, "regions.json"), "utf-8"));
    const regions = regionsJson.regions || [];
    tlog("regions:", regions.length);

    // ---- 3. ASR per region (faster-whisper, fully local) ---------------
    // One python subprocess transcribes every region with a single model
    // instance. The transcription contract is unchanged: one plain-text
    // region_NNN.txt per VAD region, consumed by `finish`. Retries cover
    // transient local failures only (no credentials, no network involved).
    const transcribeArgs = [
      path.join(SCRIPTS, "main.py"), "transcribe", "--workdir", workdir,
    ];
    if (language && language !== "auto") {
      if (!/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})?$/.test(language)) {
        throw new Error(`unsupported language code "${language}" (expected e.g. "en", "de", "fr")`);
      }
      transcribeArgs.push("--language", language);
    }
    writeProgress("transcribing", 0.08, "loading speech recognition model");
    let asrFailures = 0;
    let lastAsrError = "";
    let asrRan = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await run(pythonBin(), transcribeArgs);
        asrRan = true;
        break;
      } catch (e) {
        asrFailures++;
        lastAsrError = e.message || String(e);
        tlog(`transcribe attempt ${attempt} failed:`, lastAsrError);
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    if (!asrRan) {
      throw new Error(
        `speech recognition failed after ${asrFailures} attempts ` +
        `(last error: ${lastAsrError.replace(/\s+/g, " ").slice(0, 180)}) — please retry`
      );
    }
    let anyText = false;
    for (const r of regions) {
      const p = path.join(workdir, `region_${String(r.index).padStart(3, "0")}.txt`);
      if (fs.existsSync(p) && fs.readFileSync(p, "utf-8").trim()) {
        anyText = true;
        break;
      }
    }
    if (!anyText) {
      throw new Error("speech recognition returned no text (is there speech in the audio?)");
    }
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(workdir, "asr_meta.json"), "utf-8"));
      const lang = meta.language?.resolved || "auto";
      tlog(`asr done: model=${meta.model} lang=${lang} wall=${meta.wallSec}s rtf=${meta.realTimeFactor} rss=${meta.peakRssMb}MB`);
    } catch {
      tlog("asr done (no asr_meta.json found)");
    }

    // ---- 4. align + measure ---------------------------------------------
    writeProgress("loading-aligner", 0.42, "loading phoneme model");
    await run(pythonBin(), [
      path.join(SCRIPTS, "main.py"), "finish",
      "--workdir", workdir, "--analysis-id", analysisId, "--maxformant", formantMax,
    ]);

    writeProgress("done", 1.0, "analysis complete");
    tlog("done");
    process.exit(0);
  } catch (e) {
    tlog("ERROR:", e.message, e.stack);
    writeProgress("error", 0, e.message || String(e));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
