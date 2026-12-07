import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { analysisDir, readAnalysisJson, runPython, pythonErrorDetail, PHONETICS_DIR } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/**
 * On-demand high-resolution spectrogram + waveform patch for an arbitrary
 * time interval. Used when the user zooms into the main (recording) or word
 * window, so the zoomed view is rendered from the audio instead of stretching
 * the pre-computed overview bins.
 */
const specJobs: Record<string, Promise<unknown>> = {};

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const dir = analysisDir(id);
  const analysis = readAnalysisJson(id);
  if (!analysis) {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }
  const duration = Number(analysis.durationSec) || 0;

  let t0 = Number(req.nextUrl.searchParams.get("t0"));
  let t1 = Number(req.nextUrl.searchParams.get("t1"));
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
    return NextResponse.json({ error: "t0/t1 must be numbers" }, { status: 400 });
  }
  if (t0 > t1) [t0, t1] = [t1, t0];
  t0 = Math.max(0, Math.min(t0, duration));
  t1 = Math.max(0, Math.min(t1, duration));
  if (t1 - t0 < 0.01) t1 = Math.min(duration, t0 + 0.01);

  const specdir = path.join(dir, "specs");
  const target = path.join(specdir, `range_${t0.toFixed(3)}_${t1.toFixed(3)}.json`);
  try {
    if (!fs.existsSync(target)) {
      fs.mkdirSync(specdir, { recursive: true });
      specJobs[target] ??= runPython(
        [
          path.join(PHONETICS_DIR, "main.py"), "rangespec",
          "--analysis-dir", dir,
          "--t0", t0.toFixed(4), "--t1", t1.toFixed(4),
          "--out", target,
        ],
        60_000
      ).finally(() => {
        delete specJobs[target];
      });
      await specJobs[target];
    }
    if (!fs.existsSync(target)) {
      return NextResponse.json({ error: "spectrogram unavailable" }, { status: 404 });
    }
    const buf = fs.readFileSync(target, "utf-8");
    return new NextResponse(buf, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=86400, immutable",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: "spectrogram rendering failed", detail: pythonErrorDetail(e) },
      { status: 500 }
    );
  }
}
