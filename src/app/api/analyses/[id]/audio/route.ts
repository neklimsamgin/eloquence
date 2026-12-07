import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { Readable } from "node:stream";
import { analysisDir } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/** Extensions browsers can play natively in an <audio> element. */
const BROWSER_PLAYABLE = new Set([
  ".mp3", ".wav", ".m4a", ".aac", ".mp4", ".webm", ".ogg", ".oga", ".opus", ".flac",
]);

const MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".mp4": "audio/mp4",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
};

/**
 * Best-quality audio for playback, in priority order:
 *   1. playback.wav  — full-rate PCM produced by the pipeline (new runs)
 *   2. original.<ext> — the untouched upload, when the browser can play it
 *   3. audio.wav     — the 16 kHz analysis downmix (last resort, muffled)
 * The 16 kHz analysis timeline and these files share the same clock, so
 * time-based seeking (word playback) is unaffected.
 */
function pickPlaybackFile(dir: string): { file: string; type: string } | null {
  const playback = path.join(dir, "playback.wav");
  if (fs.existsSync(playback)) return { file: playback, type: "audio/wav" };
  const original = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith("original.") && BROWSER_PLAYABLE.has(path.extname(f).toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  if (original) {
    const ext = path.extname(original).toLowerCase();
    return { file: path.join(dir, original), type: MIME[ext] || "application/octet-stream" };
  }
  const analysis = path.join(dir, "audio.wav");
  if (fs.existsSync(analysis)) return { file: analysis, type: "audio/wav" };
  return null;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const picked = pickPlaybackFile(analysisDir(id));
  if (!picked) {
    return NextResponse.json({ error: "audio not found" }, { status: 404 });
  }
  const total = fs.statSync(picked.file).size;
  const baseHeaders: Record<string, string> = {
    "Content-Type": picked.type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=3600",
  };

  const range = req.headers.get("range");
  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    if (m) {
      const start = parseInt(m[1], 10);
      const end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
      if (start <= end) {
        const stream = fs.createReadStream(picked.file, { start, end });
        return new NextResponse(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 206,
          headers: {
            ...baseHeaders,
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${total}`,
          },
        });
      }
    }
  }

  const stream = fs.createReadStream(picked.file);
  return new NextResponse(Readable.toWeb(stream) as unknown as ReadableStream, {
    headers: { ...baseHeaders, "Content-Length": String(total) },
  });
}
