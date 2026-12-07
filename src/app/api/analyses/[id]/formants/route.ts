import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { analysisDir, readAnalysisJson, runPython, pythonErrorDetail, PHONETICS_DIR } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/**
 * On-demand Praat-style Formant listing (time, F1-F5, B1-B5 per analysis
 * frame). Two modes:
 *   - ?index=N          listing for the window of word N (word popup)
 *   - ?t0=..&t1=..      listing for an arbitrary highlighted interval
 *                       (Praat's Listing on a selection; used by both the
 *                       main and the word window)
 * Cached per (word | interval, formant ceiling): the ceiling is part of the
 * cache key, so re-measuring never serves stale listings.
 */
const listJobs: Record<string, Promise<unknown>> = {};

function fmtRangeName(t0: number, t1: number, hz: number) {
  return `range_${t0.toFixed(3)}_${t1.toFixed(3)}_${hz}`;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const dir = analysisDir(id);
  const analysis = readAnalysisJson(id);
  if (!analysis) {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }
  const hz = Math.round(Number(analysis.formantMax) || 5500);
  const duration = Number(analysis.durationSec) || 0;

  const rangeMode =
    req.nextUrl.searchParams.has("t0") && req.nextUrl.searchParams.has("t1");

  const listdir = path.join(dir, "lists");
  let target: string;
  const pyArgs: string[] = [
    path.join(PHONETICS_DIR, "main.py"),
    "formantlist",
    "--analysis-dir",
    dir,
  ];

  if (rangeMode) {
    let t0 = Number(req.nextUrl.searchParams.get("t0"));
    let t1 = Number(req.nextUrl.searchParams.get("t1"));
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
      return NextResponse.json({ error: "t0/t1 must be numbers" }, { status: 400 });
    }
    if (t0 > t1) [t0, t1] = [t1, t0];
    t0 = Math.max(0, Math.min(t0, duration));
    t1 = Math.max(0, Math.min(t1, duration));
    if (t1 - t0 < 0.01) t1 = Math.min(duration, t0 + 0.01);
    target = path.join(listdir, `${fmtRangeName(t0, t1, hz)}.json`);
    pyArgs.push("--t0", t0.toFixed(4), "--t1", t1.toFixed(4), "--hz", String(hz));
  } else {
    const index = Math.max(
      0,
      parseInt(req.nextUrl.searchParams.get("index") || "0", 10) || 0
    );
    target = path.join(listdir, `word_${index}_${hz}.json`);
    pyArgs.push("--index", String(index), "--hz", String(hz));
  }
  pyArgs.push("--out", target);

  try {
    if (!fs.existsSync(target)) {
      fs.mkdirSync(listdir, { recursive: true });
      listJobs[target] ??= runPython(pyArgs, 120_000).finally(() => {
        delete listJobs[target];
      });
      await listJobs[target];
    }
    if (!fs.existsSync(target)) {
      return NextResponse.json({ error: "formant listing unavailable" }, { status: 404 });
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
      { error: "formant listing failed", detail: pythonErrorDetail(e) },
      { status: 500 }
    );
  }
}
