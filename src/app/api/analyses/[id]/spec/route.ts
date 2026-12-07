import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { analysisDir, runPython, pythonErrorDetail, PHONETICS_DIR } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/**
 * On-demand high-resolution spectrogram patch for one word
 * (client-side canvas rendering with hover read-outs).
 */
export async function GET(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const index = Math.max(0, parseInt(req.nextUrl.searchParams.get("index") || "0", 10) || 0);
  const dir = analysisDir(id);
  if (!fs.existsSync(path.join(dir, "analysis.json"))) {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }
  const specdir = path.join(dir, "specs");
  const target = path.join(specdir, `word_${index}.json`);
  try {
    if (!fs.existsSync(target)) {
      fs.mkdirSync(specdir, { recursive: true });
      await runPython(
        [
          path.join(PHONETICS_DIR, "main.py"), "specpatch",
          "--analysis-dir", dir, "--index", String(index), "--out", target,
        ],
        60_000
      );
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
