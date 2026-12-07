/**
 * Benchmark the outgoing GLM cloud ASR against the demo recording.
 * Sends the exact region files the pipeline produced (and the full 16 kHz
 * mono wav) to zai.audio.asr.create, measures wall-clock latency per call.
 * Leaves result JSON at /tmp/glm_asr_bench.json.
 *
 * Usage: node scripts/bench_glm_asr.mjs <analysisDir> [extraAudio...]
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const dir = process.argv[2];
if (!dir || !fs.existsSync(dir)) {
  console.error("usage: node scripts/bench_glm_asr.mjs <analysisDir> [extraAudio...]");
  process.exit(1);
}
const extra = process.argv.slice(3);

const { default: ZAI } = await import("z-ai-web-dev-sdk");
const zai = await ZAI.create();

const regions = JSON.parse(fs.readFileSync(path.join(dir, "regions.json"), "utf-8")).regions;
const results = [];

async function bench(file, label) {
  const b64 = fs.readFileSync(file).toString("base64");
  let ok = true, err = "", text = "", ms = 0, attempts = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    const t0 = performance.now();
    attempts = attempt + 1;
    try {
      const res = await zai.audio.asr.create({ file_base64: b64 });
      text = (res?.text || "").trim();
      ms = Math.round(performance.now() - t0); // latency of the successful call
      ok = true; err = "";
      break;
    } catch (e) {
      ok = false; err = e.message || String(e);
      const wait = 8000 * (attempt + 1);
      console.error(`  ${label} attempt ${attempt + 1} failed (${err.slice(0, 90)}), retry in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  const entry = { label, file: path.basename(file), ok, ms, attempts, text };
  if (err) entry.error = err;
  results.push(entry);
  console.log(`${label.padEnd(14)} ${path.basename(file).padEnd(16)} ${ok ? "ok " : "ERR"} ${String(ms).padStart(6)} ms (x${attempts})  "${text.slice(0, 70)}"`);
}

for (const r of regions) {
  await bench(path.join(dir, r.file), `region_${r.index}`);
}
await bench(path.join(dir, "audio.wav"), "full-audio");
for (const f of extra) await bench(f, "extra");

fs.writeFileSync("/tmp/glm_asr_bench.json", JSON.stringify(results, null, 2));
console.log("saved /tmp/glm_asr_bench.json");
