"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Play, Pause, ScrollText, X } from "lucide-react";
import type { Analysis, RangePatch } from "@/lib/phonetics-types";
import { b64ToUint8, b64ToInt16 } from "@/lib/phonetics-consts";
import { useSmoothView } from "@/hooks/useSmoothView";
import FormantListingDialog from "./FormantListingDialog";

type Props = {
  analysis: Analysis;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  selectedWord: number | null;
  matchedWordIdxs: Set<number>;
  currentTime: number;
  onSeek: (t: number) => void;
  /** Play from t and stop at stopT (used for the highlighted interval). */
  onPlayRange: (t: number, stopT: number) => void;
};

/** Minimum visible span (s). */
const MIN_VIEW = 0.02;
const TICK_STEPS = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01];

type Sel = { t0: number; t1: number };

/**
 * Waveform + spectrogram overview of the whole recording with word regions,
 * playhead, Praat-style zoom (in/out/sel/all + wheel) and interval selection
 * (hold LMB and drag) with a per-interval formant listing.
 */
export default function OverviewCard({
  analysis, audioRef, selectedWord, matchedWordIdxs, currentTime, onSeek, onPlayRange,
}: Props) {
  const waveRef = useRef<HTMLCanvasElement>(null);
  const specRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x0: number; t0: number; moved: boolean } | null>(null);
  const panRef = useRef<{ startX: number; v0: number; v1: number } | null>(null);
  const [playing, setPlaying] = useState(false);

  const duration = analysis.durationSec || 1;

  // zoom view (null = whole recording) + selection interval;
  // eased transitions make zooming feel smooth instead of abrupt
  const fullView = useMemo(() => ({ t0: 0, t1: duration }), [duration]);
  const { view, animateTo, setInstant: setViewInstant, getLogical } = useSmoothView(fullView);
  const [sel, setSel] = useState<Sel | null>(null);
  const [selListingOpen, setSelListingOpen] = useState(false);
  const [rangeSpec, setRangeSpec] = useState<{ key: string; patch: RangePatch } | null>(null);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("ended", onPause);
    return () => {
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("ended", onPause);
    };
  }, [audioRef]);

  const spec = analysis.overviewSpec;
  const words = analysis.words;

  const vt0 = view?.t0 ?? 0;
  const vt1 = view?.t1 ?? duration;

  // high-resolution re-render of the zoomed view (debounced, one retry so a
  // transient hiccup does not leave the zoomed view permanently blurry)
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

  const zoomAt = useCallback(
    (anchorT: number, factor: number) => {
      // zoom/pan arithmetic uses the *committed* (logical) window so that a
      // burst of wheel events compounds instead of re-reading a stale render
      const cur = getLogical() ?? { t0: 0, t1: duration };
      const span = cur.t1 - cur.t0;
      const newSpan = Math.min(Math.max(span / factor, MIN_VIEW), duration);
      const a = Math.min(Math.max(anchorT, cur.t0), cur.t1);
      let n0 = a - newSpan / 2;
      let n1 = a + newSpan / 2;
      if (n0 < 0) {
        n0 = 0;
        n1 = newSpan;
      }
      if (n1 > duration) {
        n1 = duration;
        n0 = duration - newSpan;
      }
      animateTo(n1 - n0 >= duration - 1e-9 ? null : { t0: n0, t1: n1 });
    },
    [duration, animateTo, getLogical]
  );

  /** Slide the visible window by dt seconds (pan), clamped to the recording. */
  const panBy = useCallback(
    (dt: number) => {
      const cur = getLogical();
      if (!cur) return; // nothing to pan at full view
      const span = cur.t1 - cur.t0;
      let n0 = cur.t0 + dt;
      let n1 = cur.t1 + dt;
      if (n0 < 0) {
        n0 = 0;
        n1 = n0 + span;
      }
      if (n1 > duration) {
        n1 = duration;
        n0 = n1 - span;
      }
      setViewInstant({ t0: n0, t1: n1 });
    },
    [duration, setViewInstant, getLogical]
  );

  const zoomToSel = useCallback(() => {
    if (!sel) return;
    let n0 = Math.max(0, sel.t0);
    let n1 = Math.min(duration, sel.t1);
    if (n1 - n0 < MIN_VIEW) {
      const c = (n0 + n1) / 2;
      n0 = c - MIN_VIEW / 2;
      n1 = c + MIN_VIEW / 2;
      if (n0 < 0) {
        n0 = 0;
        n1 = MIN_VIEW;
      }
      if (n1 > duration) {
        n1 = duration;
        n0 = duration - MIN_VIEW;
      }
    }
    animateTo(n1 - n0 >= duration - 1e-9 ? null : { t0: n0, t1: n1 });
  }, [sel, duration, animateTo]);

  const draw = useCallback(() => {
    const dpr = window.devicePixelRatio || 1;
    const w = wrapRef.current?.clientWidth ?? 0;
    const tx = (t: number) => ((t - vt0) / Math.max(1e-6, vt1 - vt0)) * w;

    // ---------- waveform ----------
    const wc = waveRef.current;
    if (wc) {
      const h = wc.clientHeight;
      wc.width = w * dpr;
      wc.height = h * dpr;
      const ctx = wc.getContext("2d");
      if (ctx) {
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);
        // word highlight bands
        for (const word of words) {
          if (word.end < vt0 || word.start > vt1) continue;
          const x0 = tx(word.start);
          const x1 = tx(word.end);
          if (selectedWord != null && word.i === selectedWord) {
            ctx.fillStyle = "rgba(13,148,136,0.22)";
            ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
          } else if (matchedWordIdxs.has(word.i)) {
            ctx.fillStyle = "rgba(13,148,136,0.10)";
            ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
          }
        }
        if (viewPatch) {
          // crisp waveform re-rendered from the audio for the zoomed range
          const pcm = b64ToInt16(viewPatch.wav.data);
          const n = pcm.length;
          ctx.strokeStyle = "#0f172a";
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const t = viewPatch.t0 + (i / Math.max(1, n - 1)) * (viewPatch.t1 - viewPatch.t0);
            const x = tx(t);
            const v = pcm[i] / 32768;
            const half = Math.min(0.5, v) * (h - 6);
            ctx.moveTo(x, h / 2 - half);
            ctx.lineTo(x, h / 2 + half);
          }
          ctx.stroke();
        } else {
          // whole-recording envelope
          const env = analysis.waveform;
          const max = env.max || [];
          const n = max.length;
          ctx.strokeStyle = "#0f172a";
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const t = (i / Math.max(1, n - 1)) * duration;
            const x = tx(t);
            const v = (max[i] || 0) / 32768;
            const half = Math.min(0.5, v) * (h - 6);
            ctx.moveTo(x, h / 2 - half);
            ctx.lineTo(x, h / 2 + half);
          }
          ctx.stroke();
        }
        // centre line
        ctx.strokeStyle = "rgba(100,116,139,0.35)";
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(0, h / 2);
        ctx.lineTo(w, h / 2);
        ctx.stroke();
      }
    }

    // ---------- spectrogram ----------
    const sc = specRef.current;
    if (sc && spec) {
      const h = sc.clientHeight;
      sc.width = w * dpr;
      sc.height = h * dpr;
      const ctx = sc.getContext("2d");
      if (ctx) {
        ctx.scale(dpr, dpr);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        const specSrc = viewPatch ? viewPatch.spec : spec;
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
              const srcRow = nfreq - 1 - r; // flip: row 0 (low Hz) at bottom
              for (let c = 0; c < ntime; c++) {
                const v = bins[srcRow * ntime + c];
                const g = 255 - v; // dark = high energy
                const p = (r * ntime + c) * 4;
                img.data[p] = g;
                img.data[p + 1] = g;
                img.data[p + 2] = g;
                img.data[p + 3] = 255;
              }
            }
            octx.putImageData(img, 0, 0);
            ctx.imageSmoothingEnabled = true;
            // map the image's own time range onto the visible window
            const ix0 = tx(specSrc.t0);
            const ix1 = tx(specSrc.t1);
            ctx.drawImage(off, ix0, 0, ix1 - ix0, h);
          }
        }
        // word regions
        for (const word of words) {
          if (word.end < vt0 || word.start > vt1) continue;
          const x0 = tx(word.start);
          const x1 = tx(word.end);
          const isSel = selectedWord != null && word.i === selectedWord;
          if (matchedWordIdxs.has(word.i) && !isSel) {
            ctx.fillStyle = "rgba(13,148,136,0.14)";
            ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
          }
          ctx.strokeStyle = isSel ? "#0f766e" : "rgba(51,65,85,0.35)";
          ctx.lineWidth = isSel ? 2 : 0.6;
          ctx.strokeRect(x0, 0.5, Math.max(1, x1 - x0), h - 1);
        }
        // freq gridlines
        ctx.strokeStyle = "rgba(255,255,255,0.5)";
        ctx.lineWidth = 0.5;
        ctx.font = "10px sans-serif";
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        for (let f = 1000; f < spec.fmax; f += 1000) {
          const y = h - (f / spec.fmax) * h;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
          ctx.fillText(`${f}`, 3, y - 2);
        }
      }
    }
  }, [analysis, duration, words, selectedWord, matchedWordIdxs, spec, view, vt0, vt1, viewPatch]);

  useEffect(() => {
    draw();
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [draw]);

  // ------------------------------------------------------ pointer input ----
  const xToTime = useCallback(
    (clientX: number): number => {
      const el = wrapRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return vt0 + f * (vt1 - vt0);
    },
    [vt0, vt1]
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // shift or middle button: pan the zoomed window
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
    },
    [getLogical, xToTime]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const p = panRef.current;
      if (p) {
        const el = wrapRef.current;
        if (!el) return;
        const w = el.clientWidth;
        const dt = ((p.startX - e.clientX) / Math.max(1, w)) * (p.v1 - p.v0);
        const span = p.v1 - p.v0;
        let n0 = p.v0 + dt;
        let n1 = p.v1 + dt;
        if (n0 < 0) {
          n0 = 0;
          n1 = n0 + span;
        }
        if (n1 > duration) {
          n1 = duration;
          n0 = n1 - span;
        }
        setViewInstant({ t0: n0, t1: n1 });
        return;
      }
      const d = dragRef.current;
      if (!d) return;
      if (Math.abs(e.clientX - d.x0) > 4) d.moved = true;
      if (d.moved) {
        const t = xToTime(e.clientX);
        setSel({ t0: Math.min(d.t0, t), t1: Math.max(d.t0, t) });
      }
    },
    [duration, xToTime, setViewInstant]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (panRef.current) {
        panRef.current = null;
        e.currentTarget.style.cursor = "crosshair";
        return;
      }
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (!d.moved) {
        // plain click: seek (and clear the selection, like Praat)
        setSel(null);
        onSeek(xToTime(e.clientX));
      }
    },
    [xToTime, onSeek]
  );

  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    panRef.current = null;
    e.currentTarget.style.cursor = "crosshair";
  }, []);

  // wheel zoom / pan (non-passive so the page does not scroll):
  // plain wheel = zoom at the cursor, shift+wheel = pan. The per-event zoom
  // factor scales with the delta magnitude (mouse notches give a big step,
  // trackpad bursts many small steps that compound via the logical window).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      if (e.shiftKey) {
        const cur = getLogical() ?? { t0: 0, t1: duration };
        panBy((dy > 0 ? 1 : -1) * (cur.t1 - cur.t0) * 0.12);
        return;
      }
      const anchor = xToTime(e.clientX);
      const step = Math.exp(Math.min(Math.abs(dy) * 0.0018, 1.0)); // ≥1, capped ~2.7×
      zoomAt(anchor, dy < 0 ? step : 1 / step);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [xToTime, zoomAt, duration, panBy, getLogical]);

  const togglePlay = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) a.play();
    else a.pause();
  }, [audioRef]);

  const timeLabel = useMemo(() => {
    const m = Math.floor(currentTime / 60);
    const s = currentTime % 60;
    return `${m}:${s.toFixed(1).padStart(4, "0")}`;
  }, [currentTime]);

  const totalLabel = `${Math.floor(duration / 60)}:${(duration % 60).toFixed(1).padStart(4, "0")}`;

  const playheadPct =
    Math.min(1, Math.max(0, (currentTime - vt0) / Math.max(1e-6, vt1 - vt0))) * 100;
  const selLeftPct = sel
    ? Math.min(1, Math.max(0, (sel.t0 - vt0) / Math.max(1e-6, vt1 - vt0))) * 100
    : 0;
  const selWidthPct = sel
    ? (Math.min(sel.t1, vt1) - Math.max(sel.t0, vt0)) / Math.max(1e-6, vt1 - vt0) * 100
    : 0;
  const selVisible = sel != null && sel.t1 > vt0 && sel.t0 < vt1;
  const selDurMs = sel ? Math.round((sel.t1 - sel.t0) * 1000) : 0;

  // tick labels for the visible window: pick the largest step that still
  // yields at least 3 ticks so a zoomed view always shows a readable grid
  const viewSpan = vt1 - vt0;
  const tickStep = TICK_STEPS.find((s) => viewSpan / s >= 3) ?? TICK_STEPS[TICK_STEPS.length - 1];

  return (
    <Card className="border-slate-200">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between w-full">
          <CardTitle className="text-base">Recording overview</CardTitle>
          <div className="flex items-center gap-2">
            <span className="text-xs tabular-nums text-slate-500">
              {timeLabel} / {totalLabel}
            </span>
            <Button size="sm" variant="outline" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}>
              {playing ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <div
          ref={wrapRef}
          className="relative cursor-crosshair select-none touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          aria-label="Waveform and spectrogram — click to seek, hold and drag to highlight an interval, scroll to zoom"
        >
          <canvas ref={waveRef} className="w-full h-16 border border-slate-200 rounded-sm bg-white block" />
          {spec ? (
            <canvas ref={specRef} className="w-full h-36 border border-slate-200 rounded-sm bg-white block mt-1" />
          ) : (
            <div className="w-full h-36 border border-slate-200 rounded-sm bg-slate-50 flex items-center justify-center text-sm text-slate-400 mt-1">
              Spectrogram unavailable
            </div>
          )}
          {/* highlighted interval overlay (both panels) */}
          {selVisible && (
            <div
              className="absolute top-0 bottom-0 border-x-2 border-teal-600 bg-teal-600/15 pointer-events-none"
              style={{ left: `${selLeftPct}%`, width: `${Math.max(0.2, selWidthPct)}%` }}
              aria-hidden
            />
          )}
          {/* playhead */}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-teal-600 pointer-events-none"
            style={{ left: `${playheadPct}%` }}
            aria-hidden
          />
        </div>

        {/* full-recording navigator: shows where the zoomed window sits;
            drag the band to pan, click elsewhere to centre the view */}
        <div
          className="relative h-3 rounded-full bg-slate-100 border border-slate-200 cursor-pointer"
          aria-label="Recording navigator — drag the band to pan the zoomed view, click to centre the view there"
          onClick={(e) => {
            const cur = getLogical();
            if (!cur) {
              const rect = e.currentTarget.getBoundingClientRect();
              const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
              onSeek(f * duration);
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            const span = cur.t1 - cur.t0;
            let c = f * duration;
            let n0 = c - span / 2;
            let n1 = c + span / 2;
            if (n0 < 0) {
              n0 = 0;
              n1 = span;
            }
            if (n1 > duration) {
              n1 = duration;
              n0 = n1 - span;
            }
            setViewInstant({ t0: n0, t1: n1 });
          }}
        >
          {view && (
            <div
              className="absolute inset-y-0 rounded-full bg-indigo-400/40 border border-indigo-500 cursor-ew-resize"
              style={{
                left: `${(vt0 / duration) * 100}%`,
                width: `${Math.max(0.8, ((vt1 - vt0) / duration) * 100)}%`,
              }}
              title="Zoomed view — drag to pan, double-click to show the whole recording"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => {
                e.stopPropagation();
                try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
                const startX = e.clientX;
                const cur0 = getLogical() ?? { t0: 0, t1: duration };
                const v0 = cur0.t0;
                const span = cur0.t1 - cur0.t0;
                const el = e.currentTarget.parentElement;
                const rect = el?.getBoundingClientRect();
                const w = rect?.width ?? 1;
                const onMove = (ev: PointerEvent) => {
                  const dt = ((startX - ev.clientX) / w) * duration;
                  let n0 = v0 + dt;
                  let n1 = n0 + span;
                  if (n0 < 0) {
                    n0 = 0;
                    n1 = n0 + span;
                  }
                  if (n1 > duration) {
                    n1 = duration;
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
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-teal-600 pointer-events-none"
            style={{ left: `${Math.min(100, Math.max(0, (currentTime / duration) * 100))}%` }}
            aria-hidden
          />
        </div>

        {/* zoom + selection toolbar (Praat: in / out / sel / all) */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-1" role="group" aria-label="Zoom the recording window">
            <Button
              size="sm" variant="outline" className="h-7 px-2.5 text-xs font-semibold"
              onClick={() => {
                const cur = getLogical() ?? { t0: 0, t1: duration };
                zoomAt((cur.t0 + cur.t1) / 2, 1 / 1.8);
              }}
              disabled={view == null}
              title="Zoom out (scroll down on the figure also zooms)"
            >
              out
            </Button>
            <Button
              size="sm" variant="outline" className="h-7 px-2.5 text-xs font-semibold"
              onClick={() => {
                const cur = getLogical() ?? { t0: 0, t1: duration };
                zoomAt((cur.t0 + cur.t1) / 2, 1.8);
              }}
              title="Zoom in, centred on the view (scroll up on the figure zooms at the cursor)"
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
              title="Show the whole recording"
            >
              all
            </Button>
          </div>
          <span className="text-[11px] tabular-nums text-slate-500 whitespace-nowrap">
            view {vt0.toFixed(2)}–{vt1.toFixed(2)} s{view ? ` of ${duration.toFixed(2)} s` : " (all)"}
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

        {/* time ticks for the visible window */}
        <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
          <span>{vt0.toFixed(2)}s</span>
          <span>{((vt0 + vt1) / 2).toFixed(2)}s</span>
          <span>{vt1.toFixed(2)}s</span>
        </div>
        <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
          <span>tick {tickStep >= 1 ? `${tickStep}s` : `${tickStep * 1000}ms`}</span>
          <span className="opacity-60">words shown as boxes · selected word in teal</span>
        </div>
      </CardContent>

      {/* full formant listing — highlighted interval on the main window */}
      <FormantListingDialog
        open={selListingOpen}
        onOpenChange={setSelListingOpen}
        fetchUrl={
          sel
            ? `/api/analyses/${analysis.id}/formants?t0=${sel.t0.toFixed(4)}&t1=${sel.t1.toFixed(4)}&hz=${analysis.formantMax}`
            : ""
        }
        cacheKey={sel ? `${analysis.id}:ovsel:${sel.t0.toFixed(4)}-${sel.t1.toFixed(4)}:${analysis.formantMax}` : "none"}
        title={
          sel
            ? `Formant listing — selection ${sel.t0.toFixed(3)}–${sel.t1.toFixed(3)} s (${selDurMs} ms)`
            : "Formant listing — selection"
        }
        scopeLabel="inside the selected interval"
        fallbackFormantMax={analysis.formantMax}
        downloadStem="formant-listing-selection"
        onPlayRange={onPlayRange}
      />
    </Card>
  );
}
