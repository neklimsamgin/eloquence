"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Play, Pause, X, ListMusic, Maximize2, Columns3,
} from "lucide-react";
import type { Analysis, Word, WordPatch } from "@/lib/phonetics-types";
import { b64ToUint8, b64ToInt16, FORMANT_COLORS, DIPHTHONGS } from "@/lib/phonetics-consts";

type Props = {
  analysis: Analysis;
  /** Word indexes selected for comparison (ctrl/cmd-click in the transcript). */
  wordIndexes: number[];
  /** Word index currently playing through the queue, if any. */
  playingIdx: number | null;
  isPlaying: boolean;
  onPlayWord: (start: number, end: number) => void;
  /** Open one word as the primary detail panel (no playback). */
  onFocus: (i: number) => void;
  onRemove: (i: number) => void;
  onQueuePlay: () => void;
  onQueueStop: () => void;
  onQueueClear: () => void;
};

const L = 36;
const R = 8;
const TOP = 16; // phone labels above
const WAVE_H = 32;
const SPEC_H = 96;
const TOTAL_H = TOP + WAVE_H + 4 + SPEC_H + 4;

const PLAUSIBLE = [1300, 3600, 4200, 5200];

/** One compact word panel: mini spectrogram + phonemes + vowel values. */
function WordPanel({
  analysis, word, patch, playing, isPlaying, onPlayWord, onFocus, onRemove,
}: {
  analysis: Analysis;
  word: Word;
  patch: WordPatch | null;
  playing: boolean;
  isPlaying: boolean;
  onPlayWord: (start: number, end: number) => void;
  onFocus: () => void;
  onRemove: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !patch) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    canvas.width = w * dpr;
    canvas.height = TOTAL_H * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, TOTAL_H);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, TOTAL_H);

    const plotW = w - L - R;
    const t0 = patch.t0;
    const t1 = patch.t1;
    const tx = (t: number) => L + ((t - t0) / Math.max(1e-6, t1 - t0)) * plotW;
    const fmax = patch.spec.fmax || 5000;

    // waveform
    const pcm = b64ToInt16(patch.wav.data);
    ctx.save();
    ctx.beginPath();
    ctx.rect(L, TOP, plotW, WAVE_H);
    ctx.clip();
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    const n = pcm.length;
    for (let i = 0; i < n; i++) {
      const t = patch.t0 + (i / Math.max(1, n - 1)) * (patch.t1 - patch.t0);
      const v = pcm[i] / 32768;
      const x = tx(t);
      const yy = TOP + WAVE_H / 2 - v * (WAVE_H / 2 - 1);
      if (i === 0) ctx.moveTo(x, yy);
      else ctx.lineTo(x, yy);
    }
    ctx.stroke();
    ctx.restore();

    // spectrogram
    const specTop = TOP + WAVE_H + 4;
    const bins = b64ToUint8(patch.spec.bins);
    const { nfreq, ntime } = patch.spec;
    if (nfreq > 0 && ntime > 0) {
      const off = document.createElement("canvas");
      off.width = ntime;
      off.height = nfreq;
      const octx = off.getContext("2d");
      if (octx) {
        const img = octx.createImageData(ntime, nfreq);
        for (let r = 0; r < nfreq; r++) {
          const srcRow = nfreq - 1 - r;
          for (let c = 0; c < ntime; c++) {
            const v = bins[srcRow * ntime + c];
            const g = 255 - v;
            const p = (r * ntime + c) * 4;
            img.data[p] = g;
            img.data[p + 1] = g;
            img.data[p + 2] = g;
            img.data[p + 3] = 255;
          }
        }
        octx.putImageData(img, 0, 0);
        ctx.save();
        ctx.beginPath();
        ctx.rect(L, specTop, plotW, SPEC_H);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(off, tx(patch.spec.t0), specTop, tx(patch.spec.t1) - tx(patch.spec.t0), SPEC_H);
        ctx.restore();
      }
    }
    // kHz gridlines
    ctx.font = "8px sans-serif";
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 0.5;
    for (let f = 2000; f < fmax; f += 2000) {
      const yy = specTop + SPEC_H - (f / fmax) * SPEC_H;
      ctx.beginPath();
      ctx.moveTo(L, yy);
      ctx.lineTo(L + plotW, yy);
      ctx.stroke();
      ctx.fillText(`${f / 1000}k`, L + 2, yy - 1);
    }
    ctx.fillStyle = "#64748b";
    ctx.fillText("Hz", 6, specTop + SPEC_H / 2);

    // formant dots
    const tracks = word.tracks;
    ctx.save();
    ctx.beginPath();
    ctx.rect(L, specTop, plotW, SPEC_H);
    ctx.clip();
    for (let fi = 0; fi < 4; fi++) {
      const series = tracks?.[fi === 0 ? "f1" : fi === 1 ? "f2" : fi === 2 ? "f3" : "f4"] || [];
      ctx.fillStyle = FORMANT_COLORS[fi];
      for (let k = 0; k < tracks.t.length; k++) {
        const v = series[k];
        if (v == null || v <= 0 || v > PLAUSIBLE[fi] || v < 90 || v > fmax) continue;
        const xx = tx(tracks.t[k]);
        const yy = specTop + SPEC_H - (v / fmax) * SPEC_H;
        ctx.beginPath();
        ctx.arc(xx, yy, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // phone boundaries + labels
    ctx.font = "9px sans-serif";
    for (const ph of word.phones) {
      const bx = tx(ph.start);
      const bxEnd = tx(ph.end);
      if (bx >= L - 1 && bx <= L + plotW + 1) {
        ctx.strokeStyle = "rgba(148,163,184,0.8)";
        ctx.lineWidth = 0.7;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.moveTo(bx, TOP);
        ctx.lineTo(bx, specTop + SPEC_H);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const cx = (bx + bxEnd) / 2;
      if (cx < L || cx > L + plotW) continue;
      const isVowel = ph.type === "vowel";
      ctx.fillStyle = isVowel ? "#0f766e" : "#475569";
      ctx.font = isVowel ? "bold 9px sans-serif" : "8px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(ph.ipa, cx, TOP - 4);
      ctx.textAlign = "left";
    }

    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    ctx.strokeRect(L, TOP, plotW, WAVE_H);
    ctx.strokeRect(L, specTop, plotW, SPEC_H);
  }, [word, patch]);

  useEffect(() => {
    draw();
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [draw]);

  const vowels = useMemo(
    () => word.phones.filter((p) => p.type === "vowel" && p.formants?.mid),
    [word]
  );

  return (
    <div
      className={`rounded-lg border bg-white overflow-hidden ${
        playing ? "border-teal-600 ring-2 ring-teal-400" : "border-slate-200"
      }`}
    >
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-100 bg-slate-50/70">
        <span className="font-semibold text-slate-800 truncate">“{word.word}”</span>
        <span className="font-mono text-[11px] text-teal-800 truncate hidden sm:inline">{word.display}</span>
        <Badge variant="secondary" className="shrink-0 ml-auto">{word.durMs} ms</Badge>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={() => onPlayWord(word.start, word.end)}
          aria-label={`Play ${word.word}`}
          title="Play this word"
        >
          {playing && isPlaying ? (
            <Pause className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Play className="h-3.5 w-3.5" aria-hidden />
          )}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={onFocus}
          aria-label={`Open ${word.word} in the word window`}
          title="Open in the word window"
        >
          <Maximize2 className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0 text-slate-400 hover:text-red-600"
          onClick={onRemove}
          aria-label={`Remove ${word.word} from the comparison`}
          title="Remove from comparison"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      <div className="px-1 pt-1">
        {patch ? (
          <canvas
            ref={canvasRef}
            className="w-full block"
            style={{ height: TOTAL_H }}
            aria-label={`Spectrogram of the word ${word.word} with formant tracks`}
            onClick={() => onPlayWord(word.start, word.end)}
          />
        ) : (
          <Skeleton className="w-full rounded-none" style={{ height: TOTAL_H }} />
        )}
      </div>
      {/* compact vowel values for side-by-side comparison */}
      {vowels.length > 0 && (
        <div className="px-2 py-1.5 border-t border-slate-100 space-y-1">
          {vowels.map((p, i) => {
            const isDiph = DIPHTHONGS.has(p.ipa);
            const o = p.formants!.onset!;
            const e = p.formants!.offset!;
            const m = p.formants!.mid!;
            const f1 = isDiph
              ? `${o?.f1 != null ? Math.round(o.f1) : "—"}→${e?.f1 != null ? Math.round(e.f1) : "—"}`
              : m?.f1 != null ? `${Math.round(m.f1)}` : "—";
            const f2 = isDiph
              ? `${o?.f2 != null ? Math.round(o.f2) : "—"}→${e?.f2 != null ? Math.round(e.f2) : "—"}`
              : m?.f2 != null ? `${Math.round(m.f2)}` : "—";
            return (
              <div key={i} className="flex items-center gap-2 text-[11px]">
                <span className="font-mono font-bold text-teal-800 w-7 shrink-0">{p.ipa}</span>
                <span className="text-slate-400 w-14 shrink-0 truncate" title={p.lexicalSet}>
                  {p.lexicalSet}
                </span>
                <span className="tabular-nums text-slate-700">
                  F1 {f1} · F2 {f2}
                </span>
                {p.pitchHz != null && (
                  <span className="tabular-nums text-slate-500 ml-auto">F0 {Math.round(p.pitchHz)}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Full-width comparison section: every ctrl/cmd-clicked word shown at once,
 * side by side, so vowels and spectrograms can be compared directly.
 */
export default function WordCompare({
  analysis, wordIndexes, playingIdx, isPlaying,
  onPlayWord, onFocus, onRemove, onQueuePlay, onQueueStop, onQueueClear,
}: Props) {
  // spec patches per word (fetched once, cached while mounted; transient
  // failures retry twice so a restarting server doesn't leave blank panels)
  const [patches, setPatches] = useState<Record<number, WordPatch>>({});
  useEffect(() => {
    let cancelled = false;
    const attempt = (i: number, retries: number) => {
      fetch(`/api/analyses/${analysis.id}/spec?index=${i}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no spec"))))
        .then((d: WordPatch) => {
          if (!cancelled) setPatches((p) => ({ ...p, [i]: d }));
        })
        .catch(() => {
          if (!cancelled && retries > 0) {
            setTimeout(() => {
              if (!cancelled) attempt(i, retries - 1);
            }, 700);
          }
        });
    };
    for (const i of wordIndexes) {
      if (patches[i]) continue;
      attempt(i, 2);
    }
    return () => {
      cancelled = true;
    };
  }, [analysis.id, wordIndexes, patches]);

  return (
    <Card className="border-slate-200">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between w-full gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Columns3 className="h-4 w-4 text-teal-700" aria-hidden />
            Comparing {wordIndexes.length} words
            <span className="text-xs font-normal text-slate-400">
              side by side — click a panel to play, ⤢ to open it in the word window
            </span>
          </CardTitle>
          <div className="flex items-center gap-1.5">
            {playingIdx == null ? (
              <Button size="sm" className="h-7" onClick={onQueuePlay}>
                <Play className="h-3.5 w-3.5 mr-1" aria-hidden />
                Play all
              </Button>
            ) : (
              <Button size="sm" variant="outline" className="h-7" onClick={onQueueStop}>
                <Pause className="h-3.5 w-3.5 mr-1" aria-hidden />
                Stop
              </Button>
            )}
            <Button size="sm" variant="ghost" className="h-7 text-teal-800" onClick={onQueueClear}>
              <ListMusic className="h-3.5 w-3.5 mr-1" aria-hidden />
              Clear
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {wordIndexes.map((i) => {
            const w = analysis.words[i];
            if (!w) return null;
            return (
              <WordPanel
                key={i}
                analysis={analysis}
                word={w}
                patch={patches[i] ?? null}
                playing={playingIdx === i}
                isPlaying={isPlaying}
                onPlayWord={onPlayWord}
                onFocus={() => onFocus(i)}
                onRemove={() => onRemove(i)}
              />
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
