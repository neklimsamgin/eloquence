"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Play, Pause, ChevronLeft, ChevronRight, Activity, Download, ScrollText, X, Square, ListMusic, RotateCw,
} from "lucide-react";
import type { Analysis, Word, WordPatch, RangePatch } from "@/lib/phonetics-types";
import {
  b64ToUint8, b64ToInt16, FORMANT_COLORS, FORMANT_NAMES, PITCH_COLOR, fmtHz, fmtMs, DIPHTHONGS,
} from "@/lib/phonetics-consts";
import { useSmoothView } from "@/hooks/useSmoothView";
import FormantListingDialog from "./FormantListingDialog";

type Props = {
  analysis: Analysis;
  wordIndex: number;
  currentTime: number;
  isPlaying: boolean;
  onPlayWord: (start: number, end: number) => void;
  /** Play from t and stop at stopT (in-word playback, scrubbing, listings). */
  onPlayRange: (t: number, stopT: number) => void;
  onPause: () => void;
  onNavigate?: (dir: 1 | -1) => void;
  /** Multi-word play queue (word indexes in play order). */
  queue: number[];
  /** Position of the currently playing word inside the queue, if playing. */
  queuePlayingPos: number | null;
  onQueuePlay: () => void;
  onQueueStop: () => void;
  onQueueRemove: (wordIndex: number) => void;
  onQueueClear: () => void;
};

const L = 48; // left margin (Hz axis)
const R = 12;
const TOP = 26; // phone labels above
const WAVE_H = 60;
const SPEC_H = 210;
const PITCH_H = 78;
const GAP = 16;
const BOT = 20; // time axis

/** Minimum visible span (s) — one Praat analysis frame is ~6 ms. */
const MIN_VIEW = 0.02;
const TICK_STEPS = [1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002];

type Sel = { t0: number; t1: number };

export default function WordDetail({
  analysis, wordIndex, currentTime, isPlaying,
  onPlayWord, onPlayRange, onPause, onNavigate,
  queue, queuePlayingPos, onQueuePlay, onQueueStop, onQueueRemove, onQueueClear,
}: Props) {
  const word: Word | undefined = analysis.words[wordIndex];
  const [patch, setPatch] = useState<WordPatch | null>(null);
  // "idle" (loading/ok — derived from patch presence) or "error" (fetch gave
  // up after retries). A failed fetch used to leave an infinite skeleton —
  // now it retries and shows an error with a retry button, so the word
  // window never gets stuck when the server hiccups.
  const [specState, setSpecState] = useState<"idle" | "error">("idle");
  const [specAttempt, setSpecAttempt] = useState(0);
  // server-reported reason for the last spec failure (shown in the error card
  // so a broken analysis backend is diagnosable instead of looking like the
  // word window simply fails to switch)
  const [specErr, setSpecErr] = useState<string | null>(null);
  const activePatch = patch && patch.index === wordIndex ? patch : null;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ x0: number; t0: number; moved: boolean } | null>(null);
  const panRef = useRef<{ startX: number; v0: number; v1: number } | null>(null);

  // ---- zoom view (null = whole word window) + selection interval ----
  // eased transitions make the zoom feel smooth instead of abrupt
  const fullView = useMemo(
    () => (activePatch ? { t0: activePatch.t0, t1: activePatch.t1 } : null),
    [activePatch]
  );
  const { view, animateTo, setInstant: setViewInstant, getLogical } = useSmoothView(fullView);
  const [sel, setSel] = useState<Sel | null>(null);
  const [rangeSpec, setRangeSpec] = useState<{ key: string; patch: RangePatch } | null>(null);

  // ---- formant listing popups (word window + selected interval) ----
  const [wordListingOpen, setWordListingOpen] = useState(false);
  const [selListingOpen, setSelListingOpen] = useState(false);

  // fetch the word's spectrogram patch (auto-retries twice, then offers a
  // manual retry button instead of an endless skeleton); "loading" is
  // derived (no patch yet and no error), so no state is set here directly
  useEffect(() => {
    let cancelled = false;
    const url = `/api/analyses/${analysis.id}/spec?index=${wordIndex}`;
    const attempt = (retries: number) => {
      let serverDetail = "";
      fetch(url)
        .then((r) => {
          if (r.ok) return r.json();
          // surface the server's reason (missing package, timeout, ...) so the
          // error card can tell the user what actually went wrong
          return r
            .json()
            .catch(() => ({}))
            .then((d: { detail?: string; error?: string }) => {
              serverDetail =
                typeof d?.detail === "string" && d.detail
                  ? d.detail
                  : typeof d?.error === "string" && d.error
                    ? d.error
                    : `HTTP ${r.status}`;
              return Promise.reject(new Error("no spec"));
            });
        })
        .then((d: WordPatch) => {
          if (!cancelled) {
            setPatch(d);
            setSpecState("idle");
          }
        })
        .catch(() => {
          if (cancelled) return;
          if (retries > 0) {
            setTimeout(() => {
              if (!cancelled) attempt(retries - 1);
            }, 700);
          } else {
            setSpecErr(serverDetail || null);
            setSpecState("error");
          }
        });
    };
    attempt(2);
    return () => {
      cancelled = true;
    };
  }, [analysis.id, wordIndex, specAttempt]);

  // reset the zoom / selection when another word is opened
  // (adjust-state-on-prop-change pattern; see react.dev/learn/you-might-not-need-an-effect)
  const [prevWordIndex, setPrevWordIndex] = useState(wordIndex);
  if (prevWordIndex !== wordIndex) {
    setPrevWordIndex(wordIndex);
    setViewInstant(null);
    setSel(null);
    setRangeSpec(null);
    setSelListingOpen(false);
    setSpecState("idle");
    setSpecErr(null);
  }

  const fullT0 = activePatch?.t0 ?? 0;
  const fullT1 = activePatch?.t1 ?? 0;
  const vt0 = view?.t0 ?? fullT0;
  const vt1 = view?.t1 ?? fullT1;

  // high-resolution re-render of the zoomed view (debounced, with retries)
  const viewKey = view ? `${view.t0.toFixed(3)}_${view.t1.toFixed(3)}` : "";
  useEffect(() => {
    if (!view) return;
    let cancelled = false;
    const ctrl = new AbortController();
    const key = viewKey;
    const url = `/api/analyses/${analysis.id}/specrange?t0=${view.t0.toFixed(4)}&t1=${view.t1.toFixed(4)}`;
    const attempt = (retries: number) => {
      fetch(url, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no range spec"))))
        .then((p: RangePatch) => {
          if (!cancelled) setRangeSpec({ key, patch: p });
        })
        .catch((err) => {
          if (cancelled || err?.name === "AbortError") return;
          if (retries > 0) setTimeout(() => attempt(retries - 1), 700);
        });
    };
    const timer = setTimeout(() => attempt(2), 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [analysis.id, view, viewKey]);

  const viewPatch = view && rangeSpec?.key === viewKey ? rangeSpec.patch : null;

  const vowels = useMemo(
    () => (word ? word.phones.filter((p) => p.type === "vowel" && p.formants?.mid) : []),
    [word]
  );

  // ---------------------------------------------------------------- zoom ----
  const zoomAt = useCallback(
    (anchorT: number, factor: number) => {
      if (!activePatch) return;
      // zoom/pan arithmetic uses the *committed* (logical) window so that a
      // burst of wheel events compounds instead of re-reading a stale render
      const cur = getLogical() ?? { t0: activePatch.t0, t1: activePatch.t1 };
      const span = cur.t1 - cur.t0;
      const fullSpan = activePatch.t1 - activePatch.t0;
      const newSpan = Math.min(Math.max(span / factor, MIN_VIEW), fullSpan);
      const a = Math.min(Math.max(anchorT, cur.t0), cur.t1);
      let n0 = a - newSpan / 2;
      let n1 = a + newSpan / 2;
      if (n0 < activePatch.t0) {
        n0 = activePatch.t0;
        n1 = n0 + newSpan;
      }
      if (n1 > activePatch.t1) {
        n1 = activePatch.t1;
        n0 = n1 - newSpan;
      }
      animateTo(n1 - n0 >= fullSpan - 1e-9 ? null : { t0: n0, t1: n1 });
    },
    [activePatch, animateTo, getLogical]
  );

  const zoomToSel = useCallback(() => {
    if (!activePatch || !sel) return;
    let n0 = Math.max(activePatch.t0, sel.t0);
    let n1 = Math.min(activePatch.t1, sel.t1);
    if (n1 - n0 < MIN_VIEW) {
      const c = (n0 + n1) / 2;
      n0 = c - MIN_VIEW / 2;
      n1 = c + MIN_VIEW / 2;
      if (n0 < activePatch.t0) {
        n0 = activePatch.t0;
        n1 = n0 + MIN_VIEW;
      }
      if (n1 > activePatch.t1) {
        n1 = activePatch.t1;
        n0 = n1 - MIN_VIEW;
      }
    }
    const fullSpan = activePatch.t1 - activePatch.t0;
    animateTo(n1 - n0 >= fullSpan - 1e-9 ? null : { t0: n0, t1: n1 });
  }, [activePatch, sel, animateTo]);

  /** Slide the visible window by dt seconds (pan), clamped to the word. */
  const panBy = useCallback(
    (dt: number) => {
      if (!activePatch) return;
      const cur = getLogical();
      if (!cur) return; // nothing to pan at full view
      const span = cur.t1 - cur.t0;
      let n0 = cur.t0 + dt;
      let n1 = cur.t1 + dt;
      if (n0 < activePatch.t0) {
        n0 = activePatch.t0;
        n1 = n0 + span;
      }
      if (n1 > activePatch.t1) {
        n1 = activePatch.t1;
        n0 = n1 - span;
      }
      setViewInstant({ t0: n0, t1: n1 });
    },
    [activePatch, setViewInstant, getLogical]
  );

  // ------------------------------------------------------------- drawing ----
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !word || !activePatch) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const totalH = TOP + WAVE_H + GAP + SPEC_H + GAP + PITCH_H + BOT;
    canvas.width = w * dpr;
    canvas.height = totalH * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, totalH);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, totalH);

    const plotW = w - L - R;
    const t0 = view?.t0 ?? activePatch.t0;
    const t1 = view?.t1 ?? activePatch.t1;
    const tx = (t: number) => L + ((t - t0) / (t1 - t0)) * plotW;
    const fmax = activePatch.spec.fmax || 5000;

    const waveTop = TOP;
    const specTop = TOP + WAVE_H + GAP;
    const pitchTop = specTop + SPEC_H + GAP;

    // zoomed views are re-rendered from the audio at full resolution
    const specSrc = viewPatch ? viewPatch.spec : activePatch.spec;
    const wavSrc = viewPatch ? viewPatch.wav : activePatch.wav;
    const wavT0 = viewPatch ? viewPatch.t0 : activePatch.t0;
    const wavT1 = viewPatch ? viewPatch.t1 : activePatch.t1;

    // ---- time ticks (absolute, like Praat's Sound window) ----
    // pick the largest step that still yields ≥ 3 ticks, so zoomed views
    // always show a readable time grid (the old <=10 rule picked 1 s steps
    // for any span under 10 s — i.e. no ticks at all inside a word window)
    ctx.font = "9px sans-serif";
    ctx.fillStyle = "#94a3b8";
    ctx.strokeStyle = "#f1f5f9";
    const span = t1 - t0;
    const tickStep = TICK_STEPS.find((s) => span / s >= 3) ?? TICK_STEPS[TICK_STEPS.length - 1];
    const decimals = tickStep >= 0.01 ? 2 : 3;
    for (let t = Math.ceil(t0 / tickStep) * tickStep; t <= t1 + 1e-9; t += tickStep) {
      const x = tx(t);
      ctx.beginPath();
      ctx.moveTo(x, waveTop);
      ctx.lineTo(x, pitchTop + PITCH_H);
      ctx.stroke();
      ctx.fillText(t.toFixed(decimals), x - 12, totalH - 6);
    }

    // ---- waveform panel ----
    ctx.save();
    ctx.beginPath();
    ctx.rect(L, waveTop, plotW, WAVE_H);
    ctx.clip();
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(L, waveTop + WAVE_H / 2);
    ctx.lineTo(L + plotW, waveTop + WAVE_H / 2);
    ctx.stroke();
    const pcm = b64ToInt16(wavSrc.data);
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const n = pcm.length;
    for (let i = 0; i < n; i++) {
      const t = wavT0 + (i / Math.max(1, n - 1)) * (wavT1 - wavT0);
      const x = tx(t);
      const v = pcm[i] / 32768;
      const yy = waveTop + WAVE_H / 2 - v * (WAVE_H / 2 - 2);
      if (i === 0) ctx.moveTo(x, yy);
      else ctx.lineTo(x, yy);
    }
    ctx.stroke();
    ctx.restore();

    // ---- spectrogram panel ----
    const bins = b64ToUint8(specSrc.bins);
    const { nfreq, ntime } = specSrc;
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
        // map the image's own time range onto the visible window
        const ix0 = tx(specSrc.t0);
        const ix1 = tx(specSrc.t1);
        ctx.drawImage(off, ix0, specTop, ix1 - ix0, SPEC_H);
        ctx.restore();
      }
    }
    // freq gridlines + labels
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 0.5;
    for (let f = 1000; f < fmax; f += 1000) {
      const yy = specTop + SPEC_H - (f / fmax) * SPEC_H;
      ctx.beginPath();
      ctx.moveTo(L, yy);
      ctx.lineTo(L + plotW, yy);
      ctx.stroke();
      ctx.fillText(`${f}`, L + 3, yy - 2);
    }
    ctx.fillStyle = "#64748b";
    ctx.font = "9px sans-serif";
    ctx.fillText("Hz", 4, specTop + SPEC_H / 2);

    // ---- formant dots (clipped to the spectrogram panel; a custom
    // ceiling can push F3/F4 above the 5 kHz view, like Praat they are
    // simply not drawn there) ----
    const tracks = word.tracks;
    const plausible = [1300, 3600, 4200, 5200];
    ctx.save();
    ctx.beginPath();
    ctx.rect(L, specTop, plotW, SPEC_H);
    ctx.clip();
    for (let fi = 0; fi < 4; fi++) {
      const series = tracks?.[fi === 0 ? "f1" : fi === 1 ? "f2" : fi === 2 ? "f3" : "f4"] || [];
      ctx.fillStyle = FORMANT_COLORS[fi];
      for (let k = 0; k < tracks.t.length; k++) {
        const v = series[k];
        if (v == null || v <= 0 || v > plausible[fi] || v < 90 || v > fmax) continue;
        const xx = tx(tracks.t[k]);
        const yy = specTop + SPEC_H - (v / fmax) * SPEC_H;
        ctx.beginPath();
        ctx.arc(xx, yy, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // ---- pitch panel ----
    ctx.fillStyle = "#64748b";
    ctx.font = "9px sans-serif";
    ctx.fillText("F0", 6, pitchTop + PITCH_H / 2);
    const pitchSeries = tracks?.pitch || [];
    const pitchVals = pitchSeries.filter((v): v is number => v != null);
    const pMin = Math.max(50, Math.floor((pitchVals.length ? Math.min(...pitchVals) : 80) / 25) * 25 - 25);
    const pMax = Math.ceil((pitchVals.length ? Math.max(...pitchVals) : 180) / 50) * 50 + 25;
    ctx.strokeStyle = "#f1f5f9";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#94a3b8";
    const pStep = pMax - pMin > 200 ? 50 : 25;
    for (let f = pMin; f <= pMax; f += pStep) {
      const yy = pitchTop + PITCH_H - ((f - pMin) / (pMax - pMin)) * PITCH_H;
      ctx.beginPath();
      ctx.moveTo(L, yy);
      ctx.lineTo(L + plotW, yy);
      ctx.stroke();
      ctx.fillText(`${f}`, L - 26, yy + 3);
    }
    ctx.strokeStyle = PITCH_COLOR;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (let k = 0; k < tracks.t.length; k++) {
      const v = pitchSeries[k];
      if (v == null) {
        started = false;
        continue;
      }
      const xx = tx(tracks.t[k]);
      const yy = pitchTop + PITCH_H - ((v - pMin) / (pMax - pMin)) * PITCH_H;
      if (!started) {
        ctx.moveTo(xx, yy);
        started = true;
      } else ctx.lineTo(xx, yy);
    }
    ctx.stroke();

    // ---- phone boundaries + labels ----
    ctx.font = "10px sans-serif";
    for (const ph of word.phones) {
      const bx = tx(ph.start);
      const bxEnd = tx(ph.end);
      if (bx >= L - 1 && bx <= L + plotW + 1) {
        ctx.strokeStyle = "rgba(148,163,184,0.8)";
        ctx.lineWidth = 0.8;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(bx, waveTop);
        ctx.lineTo(bx, pitchTop + PITCH_H);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const cx = (bx + bxEnd) / 2;
      if (cx < L || cx > L + plotW) continue;
      const isVowel = ph.type === "vowel";
      ctx.fillStyle = isVowel ? "#0f766e" : "#475569";
      ctx.font = isVowel ? "bold 11px sans-serif" : "10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(ph.ipa, cx, TOP - 8);
      ctx.textAlign = "left";
    }

    // ---- legend (top-right of spectrogram, away from data) ----
    ctx.font = "9px sans-serif";
    const legendW = 4 * 26 + 6;
    const legendX = L + plotW - legendW - 6;
    ctx.fillStyle = "rgba(15,23,42,0.55)";
    ctx.fillRect(legendX - 4, specTop + 4, legendW, 16);
    let lx = legendX;
    for (let fi = 0; fi < 4; fi++) {
      ctx.fillStyle = FORMANT_COLORS[fi];
      ctx.beginPath();
      ctx.arc(lx + 3, specTop + 12, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f1f5f9";
      ctx.fillText(FORMANT_NAMES[fi], lx + 8, specTop + 15);
      lx += 26;
    }

    // ---- highlighted interval (LMB drag), like a Praat selection ----
    if (sel && sel.t1 > t0 && sel.t0 < t1) {
      const sx0 = Math.max(L, tx(Math.max(sel.t0, t0)));
      const sx1 = Math.min(L + plotW, tx(Math.min(sel.t1, t1)));
      ctx.fillStyle = "rgba(13,148,136,0.13)";
      ctx.fillRect(sx0, waveTop, sx1 - sx0, pitchTop + PITCH_H - waveTop);
      ctx.strokeStyle = "#0d9488";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx0, waveTop);
      ctx.lineTo(sx0, pitchTop + PITCH_H);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx1, waveTop);
      ctx.lineTo(sx1, pitchTop + PITCH_H);
      ctx.stroke();
    }

    // ---- hover crosshair + readout ----
    const hover = hoverRef.current;
    if (hover) {
      const hx = hover.x;
      if (hx >= L && hx <= L + plotW) {
        ctx.strokeStyle = "#0d9488";
        ctx.lineWidth = 0.8;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, waveTop);
        ctx.lineTo(hx, pitchTop + PITCH_H);
        ctx.stroke();
        ctx.setLineDash([]);
        const t = t0 + ((hx - L) / plotW) * (t1 - t0);
        let idx = -1;
        let best = 1e9;
        for (let k = 0; k < tracks.t.length; k++) {
          const d = Math.abs(tracks.t[k] - t);
          if (d < best) {
            best = d;
            idx = k;
          }
        }
        const lines: string[] = [`t = ${t.toFixed(3)} s`];
        if (hover.y >= specTop && hover.y <= specTop + SPEC_H) {
          const hz = ((specTop + SPEC_H - hover.y) / SPEC_H) * fmax;
          lines.push(`cursor = ${Math.round(hz)} Hz`);
        }
        if (idx >= 0) {
          const f1 = tracks.f1?.[idx];
          const f2 = tracks.f2?.[idx];
          const f3 = tracks.f3?.[idx];
          const f4 = tracks.f4?.[idx];
          const f0 = tracks.pitch?.[idx];
          if (f1) lines.push(`F1 ${Math.round(f1)} Hz`);
          if (f2) lines.push(`F2 ${Math.round(f2)} Hz`);
          if (f3) lines.push(`F3 ${Math.round(f3)} Hz`);
          if (f4) lines.push(`F4 ${Math.round(f4)} Hz`);
          if (f0) lines.push(`F0 ${Math.round(f0)} Hz`);
        }
        ctx.font = "10px monospace";
        const boxW = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 12;
        const boxH = lines.length * 13 + 8;
        let bx = hx + 10;
        if (bx + boxW > w - R) bx = hx - boxW - 10;
        const by = specTop + 6;
        ctx.fillStyle = "rgba(15,23,42,0.88)";
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.fillStyle = "#f8fafc";
        lines.forEach((s, i2) => ctx.fillText(s, bx + 6, by + 16 + i2 * 13));
      }
    }

    // panel frames
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    ctx.strokeRect(L, waveTop, plotW, WAVE_H);
    ctx.strokeRect(L, specTop, plotW, SPEC_H);
    ctx.strokeRect(L, pitchTop, plotW, PITCH_H);
  }, [word, activePatch, view, viewPatch, sel]);

  useEffect(() => {
    draw();
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [draw]);

  // ------------------------------------------------------ pointer input ----
  /** clientX -> time inside the visible window (clamped). */
  const xToTime = useCallback(
    (clientX: number): number => {
      const canvas = canvasRef.current;
      if (!canvas || !activePatch) return 0;
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.clientWidth / rect.width;
      const x = (clientX - rect.left) * scaleX;
      const plotW = canvas.clientWidth - L - R;
      const cur0 = view?.t0 ?? activePatch.t0;
      const cur1 = view?.t1 ?? activePatch.t1;
      const f = Math.min(1, Math.max(0, (x - L) / plotW));
      return cur0 + f * (cur1 - cur0);
    },
    [activePatch, view]
  );

  /** canvas-space x (as stored in hoverRef) -> time inside the visible window. */
  const hoverXToTime = useCallback(
    (x: number): number => {
      if (!activePatch) return 0;
      const plotW = (canvasRef.current?.clientWidth ?? 0) - L - R;
      const cur0 = view?.t0 ?? activePatch.t0;
      const cur1 = view?.t1 ?? activePatch.t1;
      const f = Math.min(1, Math.max(0, (x - L) / plotW));
      return cur0 + f * (cur1 - cur0);
    },
    [activePatch, view]
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!activePatch) return;
      // shift or middle button: pan the zoomed window (nothing to pan when
      // the whole word is visible)
      if ((e.button === 0 && e.shiftKey) || e.button === 1) {
        const cur = getLogical();
        if (cur) {
          e.preventDefault();
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
          panRef.current = { startX: e.clientX, v0: cur.t0, v1: cur.t1 };
          e.currentTarget.style.cursor = "grabbing";
        }
        return;
      }
      if (e.button !== 0) return;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      dragRef.current = { x0: e.clientX, t0: xToTime(e.clientX), moved: false };
      hoverRef.current = null;
      draw();
    },
    [activePatch, xToTime, getLogical, draw]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const p = panRef.current;
      if (p) {
        const canvas = canvasRef.current;
        if (!canvas || !activePatch) return;
        const plotW = canvas.clientWidth - L - R;
        const dt = ((p.startX - e.clientX) / Math.max(1, plotW)) * (p.v1 - p.v0);
        const span = p.v1 - p.v0;
        let n0 = p.v0 + dt;
        let n1 = p.v1 + dt;
        if (n0 < activePatch.t0) {
          n0 = activePatch.t0;
          n1 = n0 + span;
        }
        if (n1 > activePatch.t1) {
          n1 = activePatch.t1;
          n0 = n1 - span;
        }
        setViewInstant({ t0: n0, t1: n1 });
        return;
      }
      const d = dragRef.current;
      if (d) {
        if (Math.abs(e.clientX - d.x0) > 4) d.moved = true;
        if (d.moved) {
          const t = xToTime(e.clientX);
          setSel({ t0: Math.min(d.t0, t), t1: Math.max(d.t0, t) });
        }
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.clientWidth / rect.width;
      hoverRef.current = {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleX,
      };
      draw();
    },
    [activePatch, xToTime, draw, setViewInstant]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (panRef.current) {
        panRef.current = null;
        e.currentTarget.style.cursor = "crosshair";
        return;
      }
      const d = dragRef.current;
      dragRef.current = null;
      if (!d || !activePatch) return;
      if (!d.moved) {
        // plain click: play from here to the end of the visible window
        setSel(null);
        const t = xToTime(e.clientX);
        const stopT = view?.t1 ?? activePatch.t1;
        onPlayRange(t, stopT);
      }
      // after a drag the selection stays (like Praat) for listing / zoom
    },
    [activePatch, xToTime, view, onPlayRange]
  );

  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = null;
    panRef.current = null;
    e.currentTarget.style.cursor = "crosshair";
  }, []);

  const onPointerLeave = useCallback(() => {
    hoverRef.current = null;
    draw();
  }, [draw]);

  // wheel zoom / pan (non-passive listener so the page does not scroll):
  // plain wheel = zoom at the cursor, shift+wheel = pan. The per-event zoom
  // factor scales with the delta magnitude (mouse notches give a big step,
  // trackpad bursts many small steps that compound via the logical window).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activePatch) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      if (e.shiftKey) {
        const cur = getLogical() ?? { t0: activePatch.t0, t1: activePatch.t1 };
        panBy((dy > 0 ? 1 : -1) * (cur.t1 - cur.t0) * 0.12);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.clientWidth / rect.width;
      const x = (e.clientX - rect.left) * scaleX;
      const plotW = canvas.clientWidth - L - R;
      const cur = getLogical() ?? { t0: activePatch.t0, t1: activePatch.t1 };
      let anchor = (cur.t0 + cur.t1) / 2;
      if (x >= L && x <= L + plotW) {
        // anchor at the pointer position inside the *visible* window
        const vis0 = view?.t0 ?? activePatch.t0;
        const vis1 = view?.t1 ?? activePatch.t1;
        anchor = vis0 + ((x - L) / plotW) * (vis1 - vis0);
      }
      const step = Math.exp(Math.min(Math.abs(dy) * 0.0018, 1.0)); // ≥1, capped ~2.7×
      zoomAt(anchor, dy < 0 ? step : 1 / step);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [activePatch, view, zoomAt, panBy, getLogical]);

  // ---- word-window time tracker ----
  const winDur = activePatch ? activePatch.t1 - activePatch.t0 : 0;
  const inWindow =
    activePatch != null && currentTime >= activePatch.t0 - 1e-6 && currentTime <= activePatch.t1 + 0.05;
  const frac = activePatch
    ? Math.min(1, Math.max(0, (currentTime - activePatch.t0) / Math.max(1e-6, activePatch.t1 - activePatch.t0)))
    : 0;
  const relT = activePatch
    ? Math.min(Math.max(currentTime - activePatch.t0, 0), winDur)
    : 0;
  const inView = activePatch != null && currentTime >= vt0 - 1e-6 && currentTime <= vt1 + 0.05;
  const fracView = Math.min(1, Math.max(0, (currentTime - vt0) / Math.max(1e-6, vt1 - vt0)));

  const barRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);

  const scrubTo = useCallback(
    (clientX: number) => {
      const el = barRef.current;
      if (!el || !activePatch) return;
      const rect = el.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      onPlayRange(activePatch.t0 + f * (activePatch.t1 - activePatch.t0), activePatch.t1);
    },
    [activePatch, onPlayRange]
  );

  const togglePlay = useCallback(() => {
    if (!activePatch || !word) return;
    if (isPlaying && inWindow) {
      onPause();
    } else if (currentTime > activePatch.t0 && currentTime < activePatch.t1) {
      onPlayRange(currentTime, activePatch.t1);
    } else {
      onPlayWord(word.start, word.end);
    }
  }, [activePatch, word, isPlaying, inWindow, currentTime, onPause, onPlayRange, onPlayWord]);

  if (!word) return null;

  const playheadLeft = `calc(${L}px + (100% - ${L + R}px) * ${fracView})`;
  const selDurMs = sel ? Math.round((sel.t1 - sel.t0) * 1000) : 0;

  return (
    <Card className="border-slate-200">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between w-full gap-2">
          <div className="min-w-0">
            <CardTitle className="text-lg leading-tight flex items-baseline gap-2 flex-wrap">
              <span className="font-semibold">“{word.word}”</span>
              <span className="font-mono text-base text-teal-800">{word.display}</span>
            </CardTitle>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              <Badge variant="secondary">{fmtMs(word.durMs)}</Badge>
              <Badge variant="secondary">
                {word.start.toFixed(2)}–{word.end.toFixed(2)} s
              </Badge>
              {word.pitch?.mean && <Badge variant="secondary">F0 {fmtHz(word.pitch.mean)}</Badge>}
              {word.intensityDb != null && (
                <Badge variant="secondary">{word.intensityDb.toFixed(1)} dB</Badge>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1 min-w-0">
            {onNavigate && (
              <>
                <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => onNavigate(-1)} aria-label="Previous word">
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </Button>
                <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => onNavigate(1)} aria-label="Next word">
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setWordListingOpen(true)}
              aria-label="Open the full formant listing for this word"
            >
              <ScrollText className="h-4 w-4 mr-1" aria-hidden />
              Listing
            </Button>
            <Button size="sm" variant="outline" asChild>
              <a
                href={`/api/analyses/${analysis.id}/figure?type=word&index=${wordIndex}`}
                download={`phonetiscope-${word.word}.png`}
                aria-label={`Download Praat-style figure of ${word.word} as PNG`}
              >
                <Download className="h-4 w-4 mr-1" aria-hidden />
                Figure
              </a>
            </Button>
            <Button size="sm" onClick={() => onPlayWord(word.start, word.end)}>
              <Play className="h-4 w-4 mr-1" aria-hidden />
              Play word
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* multi-word play queue */}
        {queue.length > 0 && (
          <div className="rounded-md border border-teal-200 bg-teal-50/60 px-2.5 py-2 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-teal-900 flex items-center gap-1.5">
                <ListMusic className="h-3.5 w-3.5" aria-hidden />
                Play queue · {queue.length} {queue.length === 1 ? "word" : "words"}
                {queuePlayingPos != null && ` · playing ${queuePlayingPos + 1}/${queue.length}`}
              </span>
              <div className="flex gap-1.5">
                {queuePlayingPos == null ? (
                  <Button size="sm" className="h-7" onClick={onQueuePlay}>
                    <Play className="h-3.5 w-3.5 mr-1" aria-hidden />
                    Play all
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" className="h-7" onClick={onQueueStop}>
                    <Square className="h-3.5 w-3.5 mr-1" aria-hidden />
                    Stop
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="h-7 text-teal-800" onClick={onQueueClear}>
                  Clear
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {queue.map((qi) => {
                const qw = analysis.words[qi];
                if (!qw) return null;
                const isCurrent = queuePlayingPos != null && queue[queuePlayingPos] === qi;
                const isShown = qi === wordIndex;
                return (
                  <span
                    key={qi}
                    className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition-colors ${
                      isCurrent
                        ? "bg-teal-700 text-white border-teal-700 font-medium"
                        : isShown
                          ? "bg-white border-teal-500 text-teal-900"
                          : "bg-white border-slate-300 text-slate-700"
                    }`}
                  >
                    {qw.word}
                    <span className="text-[9px] tabular-nums opacity-60">{qw.durMs} ms</span>
                    <button
                      className="opacity-60 hover:opacity-100"
                      onClick={() => onQueueRemove(qi)}
                      aria-label={`Remove ${qw.word} from the play queue`}
                    >
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  </span>
                );
              })}
            </div>
            <p className="text-[10px] text-teal-800/70">
              Ctrl/Cmd-click words in the transcript to add or remove them — selected
              words are shown side by side in the “Comparing” section; “Play all”
              plays them one after another and the window follows along.
            </p>
          </div>
        )}

        {/* phoneme timeline */}
        <div className="flex items-stretch gap-0.5 overflow-x-auto pb-1" aria-label="Phoneme timeline">
          {word.phones.map((p, i) => {
            const totalMs = word.phones.reduce((a, b) => a + b.durMs, 0) || 1;
            const flexBasis = `${Math.max(6, (p.durMs / totalMs) * 100)}%`;
            const isVowel = p.type === "vowel";
            return (
              <div
                key={i}
                className={`rounded-md px-2 py-1.5 text-center border min-w-14 ${
                  isVowel
                    ? "bg-teal-50 border-teal-300"
                    : "bg-slate-50 border-slate-200"
                }`}
                style={{ flexBasis, flexGrow: 1 }}
                title={`${p.ipa}${p.lexicalSet ? ` (${p.lexicalSet})` : p.manner ? ` (${p.manner} ${p.place})` : ""} · ${p.durMs} ms${p.conf ? ` · conf ${(p.conf * 100).toFixed(0)}%` : ""}`}
              >
                <div className={`font-mono text-sm ${isVowel ? "text-teal-800 font-bold" : "text-slate-700"}`}>
                  {p.ipa}
                </div>
                <div className="text-[10px] text-slate-400 tabular-nums">{p.durMs} ms</div>
              </div>
            );
          })}
        </div>

        {/* interactive spectrogram + zoom / selection + word-window tracker */}
        {!activePatch ? (
          specState === "error" ? (
            <div className="w-full h-[420px] rounded-md border border-red-200 bg-red-50/60 flex flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-sm font-medium text-red-800">
                The spectrogram for this word could not be loaded.
              </p>
              <p className="text-xs text-red-700/80">
                The request failed after several attempts — the analysis server
                may have been restarting. Other parts of the word window still
                work; retry below or pick another word.
              </p>
              {specErr && (
                <p className="text-[11px] text-red-900/70 font-mono break-words max-w-md">
                  {specErr}
                </p>
              )}
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={() => {
                  setSpecState("idle");
                  setSpecErr(null);
                  setSpecAttempt((n) => n + 1);
                }}
              >
                <RotateCw className="h-3.5 w-3.5" aria-hidden />
                Retry
              </Button>
            </div>
          ) : (
            <Skeleton className="w-full h-[420px] rounded-md" />
          )
        ) : (
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <div className="relative">
              <canvas
                ref={canvasRef}
                className="w-full block cursor-crosshair touch-none"
                style={{ height: TOP + WAVE_H + GAP + SPEC_H + GAP + PITCH_H + BOT }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onPointerLeave={onPointerLeave}
                aria-label={`Spectrogram of the word ${word.word} with formant tracks; hover for hertz values, click to play from that point, hold and drag to highlight an interval, scroll to zoom`}
              />
              {/* time tracker playhead */}
              {inWindow && inView && (
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-teal-600 pointer-events-none z-10"
                  style={{ left: playheadLeft }}
                  aria-hidden
                />
              )}
            </div>
            {/* zoom + selection toolbar (Praat: in / out / sel / all) */}
            <div className="border-t border-slate-200 bg-slate-50 px-2 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <div className="flex items-center gap-1" role="group" aria-label="Zoom the word window">
                <Button
                  size="sm" variant="outline" className="h-7 px-2.5 text-xs font-semibold"
                  onClick={() => zoomAt((vt0 + vt1) / 2, 1 / 1.8)}
                  disabled={view == null}
                  title="Zoom out (scroll down on the figure also zooms)"
                >
                  out
                </Button>
                <Button
                  size="sm" variant="outline" className="h-7 px-2.5 text-xs font-semibold"
                  onClick={() => {
                    const cur0 = view?.t0 ?? activePatch.t0;
                    const cur1 = view?.t1 ?? activePatch.t1;
                    const anchor = hoverRef.current ? hoverXToTime(hoverRef.current.x) : (cur0 + cur1) / 2;
                    zoomAt(anchor, 1.8);
                  }}
                  title="Zoom in, centred on the mouse (scroll up on the figure also zooms)"
                >
                  in
                </Button>
                <Button
                  size="sm" variant="outline" className="h-7 px-2.5 text-xs font-semibold"
                  onClick={zoomToSel}
                  disabled={!sel}
                  title="Zoom to the selected interval"
                >
                  sel
                </Button>
                <Button
                  size="sm" variant="outline" className="h-7 px-2.5 text-xs font-semibold"
                  onClick={() => animateTo(null)}
                  disabled={view == null}
                  title="Show the whole word window"
                >
                  all
                </Button>
              </div>
              <span className="text-[11px] tabular-nums text-slate-500 whitespace-nowrap">
                view {vt0.toFixed(3)}–{vt1.toFixed(3)} s
                {view ? ` · ${Math.round((vt1 - vt0) * 1000)} ms` : " (whole window)"}
              </span>
              {sel ? (
                <div className="ml-auto flex items-center gap-1 flex-wrap">
                  <span className="text-[11px] tabular-nums text-teal-800 font-medium whitespace-nowrap">
                    sel {sel.t0.toFixed(3)}–{sel.t1.toFixed(3)} s ({selDurMs} ms)
                  </span>
                  <Button
                    size="sm" variant="outline" className="h-7 px-2"
                    onClick={() => onPlayRange(sel.t0, sel.t1)}
                    title="Play the selected interval"
                  >
                    <Play className="h-3.5 w-3.5 mr-1" aria-hidden />
                    Play
                  </Button>
                  <Button
                    size="sm" variant="outline" className="h-7 px-2"
                    onClick={() => setSelListingOpen(true)}
                    title="Formant listing of the selected interval"
                  >
                    <ScrollText className="h-3.5 w-3.5 mr-1" aria-hidden />
                    Listing
                  </Button>
                  <Button
                    size="icon" variant="ghost" className="h-7 w-7"
                    onClick={() => setSel(null)}
                    aria-label="Clear the selected interval"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              ) : (
                <span className="ml-auto text-[11px] text-slate-400 whitespace-nowrap">
                  hold &amp; drag to select · scroll to zoom · shift+drag pans when zoomed
                </span>
              )}
            </div>
            {/* tracker bar: play/pause, position readout, scrub */}
            <div className="border-t border-slate-200 bg-slate-50 px-2 py-1.5 space-y-1">
              <div className="flex items-center gap-2">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 shrink-0"
                  onClick={togglePlay}
                  aria-label={isPlaying && inWindow ? "Pause word playback" : "Play word"}
                >
                  {isPlaying && inWindow ? (
                    <Pause className="h-4 w-4" aria-hidden />
                  ) : (
                    <Play className="h-4 w-4" aria-hidden />
                  )}
                </Button>
                <span className="text-xs tabular-nums text-slate-600 whitespace-nowrap">
                  {relT.toFixed(3)} / {winDur.toFixed(3)} s
                </span>
                <span className="ml-auto text-[11px] tabular-nums text-slate-400 whitespace-nowrap">
                  abs {currentTime.toFixed(3)} s
                </span>
              </div>
              <div
                ref={barRef}
                role="slider"
                tabIndex={0}
                aria-label="Word playback position — click or drag to play from any point"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(frac * 100)}
                className="relative h-6 flex items-center cursor-pointer touch-none"
                onPointerDown={(e) => {
                  try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
                  scrubbingRef.current = true;
                  scrubTo(e.clientX);
                }}
                onPointerMove={(e) => {
                  if (scrubbingRef.current) scrubTo(e.clientX);
                }}
                onPointerUp={() => {
                  scrubbingRef.current = false;
                }}
                onPointerCancel={() => {
                  scrubbingRef.current = false;
                }}
                onKeyDown={(e) => {
                  if (!activePatch) return;
                  const step = e.shiftKey ? 0.05 : 0.01;
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    const t =
                      e.key === "ArrowLeft" ? currentTime - step : currentTime + step;
                    onPlayRange(
                      Math.min(Math.max(t, activePatch.t0), activePatch.t1),
                      activePatch.t1
                    );
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    onPlayRange(activePatch.t0, activePatch.t1);
                  } else if (e.key === "End") {
                    e.preventDefault();
                    onPlayRange(Math.max(activePatch.t0, activePatch.t1 - 0.01), activePatch.t1);
                  }
                }}
              >
                <div className="relative w-full h-2 rounded-full bg-slate-200" aria-hidden>
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-teal-600"
                    style={{ width: `${frac * 100}%` }}
                  />
                  {/* selection marker on the navigator */}
                  {sel && (
                    <div
                      className="absolute inset-y-0 rounded-full bg-teal-800/40"
                      style={{
                        left: `${((sel.t0 - activePatch.t0) / Math.max(1e-6, activePatch.t1 - activePatch.t0)) * 100}%`,
                        width: `${Math.max(0.5, ((sel.t1 - sel.t0) / Math.max(1e-6, activePatch.t1 - activePatch.t0)) * 100)}%`,
                      }}
                    />
                  )}
                  <div
                    className="absolute top-1/2 h-3.5 w-3.5 -mt-[7px] rounded-full bg-teal-700 border-2 border-white shadow"
                    style={{ left: `calc(${frac * 100}% - 7px)` }}
                  />
                  {/* zoomed view window on the navigator (draggable to pan) */}
                  {view && activePatch && (
                    <div
                      className="absolute inset-y-0 rounded-full bg-indigo-400/35 border border-indigo-500 cursor-ew-resize"
                      style={{
                        left: `${((vt0 - activePatch.t0) / Math.max(1e-6, winDur)) * 100}%`,
                        width: `${Math.max(1, ((vt1 - vt0) / Math.max(1e-6, winDur)) * 100)}%`,
                      }}
                      title="Zoomed view — drag to pan, double-click to show the whole word"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
                        const startX = e.clientX;
                        const cur0 = getLogical() ?? { t0: activePatch.t0, t1: activePatch.t1 };
                        const v0 = cur0.t0;
                        const span = cur0.t1 - cur0.t0;
                        const el = e.currentTarget.parentElement;
                        const rect = el?.getBoundingClientRect();
                        const w = rect?.width ?? 1;
                        const onMove = (ev: PointerEvent) => {
                          const dt = ((startX - ev.clientX) / w) * winDur;
                          let n0 = v0 + dt;
                          let n1 = n0 + span;
                          if (n0 < activePatch.t0) {
                            n0 = activePatch.t0;
                            n1 = n0 + span;
                          }
                          if (n1 > activePatch.t1) {
                            n1 = activePatch.t1;
                            n0 = n1 - span;
                          }
                          setViewInstant({ t0: n0, t1: n1 });
                        };
                        const onUp = () => {
                          window.removeEventListener("pointermove", onMove);
                          window.removeEventListener("pointerup", onUp);
                        };
                        window.addEventListener("pointermove", onMove);
                        window.addEventListener("pointerup", onUp);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        animateTo(null);
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* formant table */}
        {vowels.length > 0 && (
          <div>
            <h4 className="text-sm font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <Activity className="h-4 w-4 text-teal-700" aria-hidden />
              Vowel formants (Burg · steady state; diphthongs show onset→offset)
            </h4>
            <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Vowel</TableHead>
                  <TableHead>Lexical set</TableHead>
                  <TableHead>F1</TableHead>
                  <TableHead>F2</TableHead>
                  <TableHead>F3</TableHead>
                  <TableHead>F4</TableHead>
                  <TableHead className="hidden xl:table-cell">B1</TableHead>
                  <TableHead className="hidden xl:table-cell">B2</TableHead>
                  <TableHead>F0</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {vowels.map((p, i) => {
                  const m = p.formants!.mid!;
                  const o = p.formants!.onset!;
                  const e = p.formants!.offset!;
                  const isDiph = DIPHTHONGS.has(p.ipa);
                  const fcell = (k: "f1" | "f2" | "f3" | "f4") => {
                    if (isDiph) {
                      const a = o?.[k];
                      const b = e?.[k];
                      return `${a != null ? Math.round(a) : "—"}→${b != null ? Math.round(b) : "—"}`;
                    }
                    return m?.[k] != null ? `${Math.round(m[k]!)}` : "—";
                  };
                  const bSrc = isDiph ? o : m;
                  return (
                    <TableRow key={i}>
                      <TableCell className="font-mono font-bold text-teal-800">{p.ipa}</TableCell>
                      <TableCell className="text-xs text-slate-500">{p.lexicalSet}</TableCell>
                      <TableCell className="tabular-nums">{fcell("f1")}</TableCell>
                      <TableCell className="tabular-nums">{fcell("f2")}</TableCell>
                      <TableCell className="tabular-nums">{fcell("f3")}</TableCell>
                      <TableCell className="tabular-nums">{fcell("f4")}</TableCell>
                      <TableCell className="tabular-nums hidden xl:table-cell">{bSrc?.b1 ? `${Math.round(bSrc.b1)}` : "—"}</TableCell>
                      <TableCell className="tabular-nums hidden xl:table-cell">{bSrc?.b2 ? `${Math.round(bSrc.b2)}` : "—"}</TableCell>
                      <TableCell className="tabular-nums">{p.pitchHz ? Math.round(p.pitchHz) : "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            </div>
            <p className="text-[10px] text-slate-400 mt-1">
              Hz. Monophthongs: median of the steady-state centre; diphthongs: first→second
              glide target (e.g. FACE /eɪ/ = [e]→[ɪ]). Formant ceiling: {analysis.formantMax} Hz —
              presets 5000 (male) / 5500 (female) / 6000 (child) or any custom 3000–8000 Hz;
              change it in the header to re-measure, drag on the figure and press “Listing” for an
              interval, or open “Listing” for the full frame-by-frame formant listing.
            </p>
          </div>
        )}

        {/* consonant summary */}
        {vowels.length === 0 && (
          <p className="text-sm text-slate-500">
            No vowels in this word. Consonants:{" "}
            {word.phones.map((p) => `${p.ipa} (${p.manner ?? "?"} ${p.place ?? "?"}${p.voiced ? ", voiced" : ", voiceless"})`).join("; ")}
          </p>
        )}

        {/* word pitch stats */}
        {word.pitch?.mean && (
          <div className="flex flex-wrap gap-1.5 text-xs text-slate-600">
            <Badge variant="outline">F0 min {fmtHz(word.pitch.min)}</Badge>
            <Badge variant="outline">F0 mean {fmtHz(word.pitch.mean)}</Badge>
            <Badge variant="outline">F0 max {fmtHz(word.pitch.max)}</Badge>
          </div>
        )}
      </CardContent>

      {/* full formant listing — word window */}
      <FormantListingDialog
        open={wordListingOpen}
        onOpenChange={setWordListingOpen}
        fetchUrl={`/api/analyses/${analysis.id}/formants?index=${wordIndex}&hz=${analysis.formantMax}`}
        cacheKey={`${analysis.id}:${wordIndex}:${analysis.formantMax}`}
        title={`Formant listing — “${word.word}”`}
        scopeLabel="inside the word"
        fallbackFormantMax={analysis.formantMax}
        downloadStem={`formant-listing-${word.word || "word"}`}
        onPlayRange={onPlayRange}
      />

      {/* full formant listing — highlighted interval */}
      <FormantListingDialog
        open={selListingOpen}
        onOpenChange={setSelListingOpen}
        fetchUrl={
          sel
            ? `/api/analyses/${analysis.id}/formants?t0=${sel.t0.toFixed(4)}&t1=${sel.t1.toFixed(4)}&hz=${analysis.formantMax}`
            : ""
        }
        cacheKey={sel ? `${analysis.id}:sel:${sel.t0.toFixed(4)}-${sel.t1.toFixed(4)}:${analysis.formantMax}` : "none"}
        title={
          sel
            ? `Formant listing — selection ${sel.t0.toFixed(3)}–${sel.t1.toFixed(3)} s (${selDurMs} ms)`
            : "Formant listing — selection"
        }
        scopeLabel="inside the selected interval"
        fallbackFormantMax={analysis.formantMax}
        downloadStem={`formant-listing-selection`}
        onPlayRange={onPlayRange}
      />
    </Card>
  );
}
