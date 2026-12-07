import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { analysisDir, readAnalysisJson, runPython, PHONETICS_DIR } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/**
 * Re-run the Praat measurement stage with a different formant ceiling.
 * Presets: 5000 Hz (male), 5500 Hz (female), 6000 Hz (child) per Praat
 * docs; any custom integer ceiling in [3000, 8000] Hz (the Nyquist limit
 * of the 16 kHz analysis audio) is accepted. Alignment stays unchanged.
 */
const MIN_CEIL = 3000;
const MAX_CEIL = 8000;

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const raw = Number(body?.maxFormantHz);
    if (!Number.isFinite(raw)) {
      return NextResponse.json(
        { error: "maxFormantHz must be a number" },
        { status: 400 }
      );
    }
    const maxFormant = Math.round(raw);
    if (maxFormant < MIN_CEIL || maxFormant > MAX_CEIL) {
      return NextResponse.json(
        { error: `formant ceiling must be between ${MIN_CEIL} and ${MAX_CEIL} Hz` },
        { status: 400 }
      );
    }

    const dir = analysisDir(id);
    if (!fs.existsSync(path.join(dir, "analysis.json"))) {
      return NextResponse.json({ error: "analysis not found" }, { status: 404 });
    }

    await runPython(
      [
        path.join(PHONETICS_DIR, "main.py"), "remeasure",
        "--analysis-dir", dir, "--maxformant", String(maxFormant),
      ],
      180_000
    );

    const analysis = readAnalysisJson(id);
    await db.analysis.update({
      where: { id },
      data: {
        formantMax: maxFormant,
        transcript: (analysis?.transcript as string) ?? undefined,
        wordCount: (analysis?.stats as Record<string, number>)?.wordCount ?? undefined,
      },
    });

    return NextResponse.json({ ok: true, formantMax: maxFormant });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "remeasure failed" },
      { status: 500 }
    );
  }
}
