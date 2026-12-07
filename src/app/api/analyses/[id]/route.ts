import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { db } from "@/lib/db";
import { analysisDir, readAnalysisJson, readProgress, syncAnalysis } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const row = await syncAnalysis(id);
    if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });

    if (row.status !== "done") {
      const progress = readProgress(id);
      return NextResponse.json({
        id: row.id,
        filename: row.filename,
        status: row.status,
        stage: progress?.stage || row.stage,
        progress: progress ? Math.round(progress.progress * 100) : row.progress,
        detail: progress?.detail ?? "",
        error: row.error,
        createdAt: row.createdAt,
      });
    }

    const full = req.nextUrl.searchParams.get("full");
    if (full !== "1") {
      return NextResponse.json({
        id: row.id,
        filename: row.filename,
        status: row.status,
        stage: "done",
        progress: 100,
        transcript: row.transcript,
        wordCount: row.wordCount,
        durationSec: row.durationSec,
        createdAt: row.createdAt,
        error: null,
      });
    }
    const analysis = readAnalysisJson(id);
    if (!analysis) {
      return NextResponse.json({ error: "analysis data missing" }, { status: 500 });
    }
    return NextResponse.json(analysis);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const dir = analysisDir(id);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    await db.analysis.deleteMany({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "failed to delete" }, { status: 500 });
  }
}
