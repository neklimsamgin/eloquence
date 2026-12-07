import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { analysisDir, spawnOrchestrator } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/**
 * Re-run a failed analysis from the original upload saved in its workdir.
 * Clears stale pipeline state (progress/regions/figures) so polling sees a
 * fresh run, then respawns the orchestrator with the same settings.
 */
export async function POST(_req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const row = await db.analysis.findUnique({ where: { id } });
    if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
    if (row.status === "processing" || row.status === "queued") {
      return NextResponse.json({ error: "this analysis is already running" }, { status: 409 });
    }

    const dir = analysisDir(id);
    if (!fs.existsSync(dir)) {
      return NextResponse.json({ error: "original file no longer exists — upload it again" }, { status: 404 });
    }

    // locate the saved original upload (uploads are stored as "original.<ext>")
    const original = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("original."))
      .sort((a, b) => b.length - a.length)[0];
    let inputPath = original ? path.join(dir, original) : null;

    if (!inputPath) {
      return NextResponse.json({ error: "original file no longer exists — upload it again" }, { status: 404 });
    }

    // clear stale pipeline state (a leftover error-stage progress.json would
    // immediately flip the row back to "error" while the new run starts)
    for (const f of ["progress.json", "analysis.json", "regions.json", "envelope.json"]) {
      fs.rmSync(path.join(dir, f), { force: true });
    }
    for (const f of fs.readdirSync(dir)) {
      if (/^region_\d+\.(wav|txt)$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    }
    fs.rmSync(path.join(dir, "figures"), { recursive: true, force: true });
    fs.rmSync(path.join(dir, "audio.wav"), { force: true });

    await db.analysis.update({
      where: { id },
      data: { status: "processing", stage: "starting", progress: 0, error: null },
    });
    spawnOrchestrator(id, inputPath, row.formantMax ?? 5500);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "retry failed" }, { status: 500 });
  }
}
