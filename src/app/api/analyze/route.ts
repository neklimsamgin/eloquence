import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { analysisDir, spawnOrchestrator } from "@/lib/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 25 * 1024 * 1024;

const ALLOWED_EXT = new Set([
  ".wav", ".mp3", ".m4a", ".mp4", ".mov", ".ogg", ".oga", ".webm", ".flac", ".aac", ".opus", ".mkv",
]);

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();

    let filename = "";
    let formantMax = 5500;

    const formantRaw = form.get("formantMax");
    if (formantRaw === "5000" || formantRaw === "5500" || formantRaw === "6000") {
      formantMax = Number(formantRaw);
    }

    // optional transcription language for the local whisper ASR. The app is
    // tuned for English (RP) and that is the ASR default; "auto" or an ISO
    // code may be passed for non-English material.
    let language = "";
    const langRaw = typeof form.get("language") === "string" ? (form.get("language") as string).trim() : "";
    if (langRaw && langRaw.toLowerCase() !== "auto") {
      if (!/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})?$/.test(langRaw)) {
        return NextResponse.json(
          { error: `unsupported language code "${langRaw}" (use an ISO code like "en" or "de", omit for the default English, or pass "auto" for detection)` },
          { status: 400 }
        );
      }
      language = langRaw.toLowerCase();
    }

    const file = form.get("file");

    if (file && typeof file === "object" && "arrayBuffer" in file) {
      const f = file as File;
      const ext = path.extname(f.name).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) {
        return NextResponse.json(
          { error: `unsupported file type "${ext}". Upload audio (wav/mp3/m4a/ogg/flac/webm) or video (mp4/mov).` },
          { status: 400 }
        );
      }
      if (f.size > MAX_BYTES) {
        return NextResponse.json({ error: `file too large (${(f.size / 1048576).toFixed(1)} MB, max 25 MB)` }, { status: 400 });
      }
      if (f.size < 500) {
        return NextResponse.json({ error: "file looks empty" }, { status: 400 });
      }
      filename = f.name;
    } else {
      return NextResponse.json({ error: "no audio file provided" }, { status: 400 });
    }

    const row = await db.analysis.create({
      data: { filename, status: "queued", stage: "queued", progress: 0, formantMax },
    });

    const dir = analysisDir(row.id);
    fs.mkdirSync(dir, { recursive: true });

    const f = file as File;
    const localInput = path.join(dir, "original" + path.extname(f.name).toLowerCase());
    const buf = Buffer.from(await f.arrayBuffer());
    fs.writeFileSync(localInput, buf);

    await db.analysis.update({ where: { id: row.id }, data: { status: "processing", stage: "starting" } });
    spawnOrchestrator(row.id, localInput, formantMax, language);

    return NextResponse.json({ id: row.id });
  } catch (e) {
    const message = e instanceof Error ? e.message : "failed to start analysis";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
