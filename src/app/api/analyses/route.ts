import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { analysisDir, syncAnalysis } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await db.analysis.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, status: true },
    });
    // sync any in-flight rows with on-disk progress so the list stays honest;
    // also flip "done" rows whose data files were removed (e.g. after a
    // workspace reset) so the list never offers results it cannot show
    const toSync = rows.filter(
      (r) =>
        r.status === "processing" ||
        r.status === "queued" ||
        (r.status === "done" && !fs.existsSync(path.join(analysisDir(r.id), "analysis.json")))
    );
    await Promise.all(toSync.map((r) => syncAnalysis(r.id).catch(() => null)));

    const final = await db.analysis.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true, filename: true, status: true, stage: true, progress: true,
        error: true, transcript: true, wordCount: true, durationSec: true,
        createdAt: true,
      },
    });
    return NextResponse.json({ analyses: final });
  } catch {
    return NextResponse.json({ error: "failed to list analyses" }, { status: 500 });
  }
}
