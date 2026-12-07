import { NextRequest, NextResponse } from "next/server";
import { getFigure, readAnalysisJson, pythonErrorDetail } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const type = req.nextUrl.searchParams.get("type") === "overview" ? "overview" : "word";
  const index = Math.max(0, parseInt(req.nextUrl.searchParams.get("index") || "0", 10) || 0);
  const meta = readAnalysisJson(id);
  const etag = `"${id}-${type}-${index}-${meta?.formantMax ?? 0}"`;

  try {
    const buf = await getFigure(id, type, index);
    if (!buf) return NextResponse.json({ error: "figure unavailable" }, { status: 404 });
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "no-cache",
        Etag: etag,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: "figure rendering failed", detail: pythonErrorDetail(e) },
      { status: 500 }
    );
  }
}
