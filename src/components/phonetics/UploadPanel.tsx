"use client";

import { useCallback, useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import {
  CloudUpload, AudioLines, MousePointerClick, Trash2, RotateCcw,
  FileAudio, Clock, LoaderCircle,
} from "lucide-react";
import type { AnalysisMeta } from "@/lib/phonetics-types";

type Props = {
  analyses: AnalysisMeta[];
  onOpen: (id: string) => void;
  onListChanged: () => void;
  onRetry: (id: string) => void;
};

export default function UploadPanel({ analyses, onOpen, onListChanged, onRetry }: Props) {
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const startAnalysis = useCallback(
    async (body: FormData) => {
      setBusy(true);
      try {
        const res = await fetch("/api/analyze", { method: "POST", body });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "failed to start");
        onListChanged();
        onOpen(data.id);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "upload failed");
      } finally {
        setBusy(false);
      }
    },
    [onOpen, onListChanged]
  );

  const handleFiles = useCallback(
    (files: FileList | null) => {
      const file = files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.set("file", file);
      fd.set("formantMax", "5500");
      startAnalysis(fd);
    },
    [startAnalysis]
  );


  const remove = useCallback(
    async (id: string) => {
      await fetch(`/api/analyses/${id}`, { method: "DELETE" });
      onListChanged();
    },
    [onListChanged]
  );

  return (
    <div className="flex flex-col gap-8">
      <section className="text-center space-y-3 pt-4">
        <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-slate-900">
          Eloquence
        </h1>
        <p className="text-lg text-slate-600 max-w-2xl mx-auto">
          Upload English speech and get a Praat-style phonetic analysis:
          every word aligned to its phonemes, with formants, pitch and
          spectrograms in hertz — one click away.
        </p>
      </section>

      <section className="grid sm:grid-cols-3 gap-4 max-w-4xl mx-auto w-full">
        {[
          { icon: CloudUpload, title: "1 · Upload", text: "Drop an audio or video file (up to 3 minutes)." },
          { icon: AudioLines, title: "2 · Align", text: "AI transcribes and force-aligns every phoneme, then Praat measures formants and pitch." },
          { icon: MousePointerClick, title: "3 · Explore", text: "Filter by phoneme, click a word, read F1-F4 in Hz on the spectrogram and vowel chart." },
        ].map((s) => (
          <Card key={s.title} className="border-slate-200">
            <CardContent className="p-5 space-y-2">
              <s.icon className="h-6 w-6 text-teal-700" aria-hidden />
              <div className="font-semibold text-slate-800">{s.title}</div>
              <p className="text-sm text-slate-600">{s.text}</p>
            </CardContent>
          </Card>
        ))}
      </section>

      <section className="max-w-3xl mx-auto w-full space-y-4">
        <Card
          className={`border-2 border-dashed transition-colors cursor-pointer ${
            dragOver ? "border-teal-600 bg-teal-50" : "border-slate-300 hover:border-teal-500"
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => fileRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") fileRef.current?.click();
          }}
          aria-label="Upload an audio file"
        >
          <CardContent className="p-10 flex flex-col items-center gap-3">
            {busy ? (
              <LoaderCircle className="h-10 w-10 text-teal-700 animate-spin" aria-hidden />
            ) : (
              <CloudUpload className="h-10 w-10 text-teal-700" aria-hidden />
            )}
            <div className="font-medium text-slate-800">
              {busy ? "Starting analysis…" : "Drop an audio file here, or click to browse"}
            </div>
            <div className="text-sm text-slate-500">
              WAV · MP3 · M4A · OGG · FLAC · WEBM · MP4 — up to 25 MB / 3 min · English speech
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".wav,.mp3,.m4a,.mp4,.mov,.ogg,.oga,.webm,.flac,.aac,.opus,.mkv,audio/*,video/*"
              className="sr-only"
              onChange={(e) => handleFiles(e.target.files)}
            />
          </CardContent>
        </Card>


      </section>

      {analyses.length > 0 && (
        <section className="max-w-3xl mx-auto w-full space-y-2">
          <h2 className="font-semibold text-slate-800">Recent analyses</h2>
          <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white">
            {analyses.map((a) => (
              <div
                key={a.id}
                className="flex items-center gap-3 p-3 hover:bg-slate-50"
              >
                <button
                  className="flex-1 flex items-center gap-3 text-left min-w-0"
                  onClick={() => onOpen(a.id)}
                >
                  {a.status === "processing" || a.status === "queued" ? (
                    <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-teal-700" aria-hidden />
                  ) : (
                    <FileAudio className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                  )}
                  <span className="truncate font-medium text-slate-800">{a.filename}</span>
                  {a.status === "done" && a.durationSec != null && (
                    <Badge variant="secondary" className="shrink-0 gap-1">
                      <Clock className="h-3 w-3" aria-hidden />
                      {a.durationSec.toFixed(1)}s
                    </Badge>
                  )}
                  {a.status === "done" && a.wordCount != null && (
                    <Badge variant="secondary" className="shrink-0">{a.wordCount} words</Badge>
                  )}
                  {a.status === "error" && (
                    <Badge variant="destructive" className="shrink-0">failed</Badge>
                  )}
                </button>
                {a.status === "error" && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 h-8 w-8 text-slate-400 hover:text-teal-700"
                    onClick={() => onRetry(a.id)}
                    aria-label={`Retry ${a.filename}`}
                    title="Retry analysis"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 h-8 w-8 text-slate-400 hover:text-red-600"
                  onClick={() => remove(a.id)}
                  aria-label={`Delete ${a.filename}`}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export function ProcessingView({ meta }: { meta: AnalysisMeta }) {
  const stageText: Record<string, string> = {
    queued: "Queued",
    starting: "Starting",
    converting: "Preparing audio",
    "detecting-speech": "Detecting speech regions",
    transcribing: "Transcribing speech (AI)",
    "loading-aligner": "Loading phoneme model",
    aligning: "Forced phoneme alignment",
    measuring: "Praat measurements",
    figures: "Rendering",
    done: "Done",
  };
  return (
    <Card className="max-w-xl mx-auto">
      <CardContent className="p-8 space-y-4">
        <div className="flex items-center gap-3">
          <LoaderCircle className="h-5 w-5 animate-spin text-teal-700" aria-hidden />
          <div className="font-medium text-slate-800">{meta.filename}</div>
        </div>
        <Progress value={meta.progress ?? 0} className="h-2" aria-label="analysis progress" />
        <div className="text-sm text-slate-600 flex items-center justify-between">
          <span>{stageText[meta.stage ?? ""] ?? meta.stage}</span>
          <span className="tabular-nums">{meta.progress ?? 0}%</span>
        </div>
        {meta.detail && <div className="text-xs text-slate-400">{meta.detail}</div>}
        <p className="text-xs text-slate-400">
          The first analysis loads the phoneme model, which can take a minute.
          Processing typically runs at roughly real-time speed.
        </p>
      </CardContent>
    </Card>
  );
}
