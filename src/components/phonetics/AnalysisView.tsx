"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  ArrowLeft, Gauge, LoaderCircle, AudioWaveform, Clock, Type, SlidersHorizontal, CircleHelp,
} from "lucide-react";
import OverviewCard from "./OverviewCard";
import TranscriptCard, { type RevealSignal } from "./TranscriptCard";
import WordDetail from "./WordDetail";
import WordCompare from "./WordCompare";
import VowelChart, { type VowelPoint } from "./VowelChart";
import type { Analysis } from "@/lib/phonetics-types";
import { DIPHTHONGS } from "@/lib/phonetics-consts";

type Props = {
  analysis: Analysis;
  filename: string;
  onBack: () => void;
  onRemeasure: (hz: number) => Promise<void>;
  remeasuring: boolean;
};

const CEILING_PRESETS = [5000, 5500, 6000];
const CEILING_MIN = 3000;
const CEILING_MAX = 8000;

export default function AnalysisView({ analysis, filename, onBack, onRemeasure, remeasuring }: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopAtRef = useRef<number | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedWord, setSelectedWord] = useState<number | null>(null);
  const [phonemeFilter, setPhonemeFilter] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customVal, setCustomVal] = useState("5500");
  // vowel-chart clicks: select + scroll the transcript to the word (no audio)
  const [reveal, setReveal] = useState<RevealSignal>(null);

  // ---- multi-word play queue (ctrl/cmd-click words in the transcript) ----
  const [wordQueue, setWordQueue] = useState<number[]>([]);
  const [queuePlay, setQueuePlay] = useState<{ list: number[]; pos: number } | null>(null);
  const queueRef = useRef<{ list: number[]; pos: number } | null>(null);
  const wordsRef = useRef(analysis.words);
  useEffect(() => {
    wordsRef.current = analysis.words;
  }, [analysis.words]);

  const cancelQueuePlayback = useCallback(() => {
    queueRef.current = null;
    setQueuePlay(null);
  }, []);

  const isPresetCeiling = CEILING_PRESETS.includes(analysis.formantMax);

  // audio play state (shared by the word panel tracker)
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("ended", onPause);
    return () => {
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("ended", onPause);
    };
  }, [audioRef]);

  // rAF playhead + backup timeupdate stop (rAF can be throttled).
  // Also advances the multi-word play queue when a word finishes.
  useEffect(() => {
    const a = audioRef.current;
    const checkStop = () => {
      if (a && stopAtRef.current != null && a.currentTime >= stopAtRef.current) {
        a.pause();
        stopAtRef.current = null;
        // queue: play the next word, if any
        const q = queueRef.current;
        if (q) {
          const nextPos = q.pos + 1;
          const w = wordsRef.current[q.list[nextPos]];
          if (nextPos < q.list.length && w) {
            queueRef.current = { list: q.list, pos: nextPos };
            setQueuePlay({ list: q.list, pos: nextPos });
            setSelectedWord(q.list[nextPos]); // the word window follows the queue
            a.currentTime = w.start;
            stopAtRef.current = w.end;
            a.play().catch(() => undefined);
          } else {
            queueRef.current = null;
            setQueuePlay(null);
          }
        }
      }
    };
    let raf = 0;
    const tick = () => {
      if (a) {
        setCurrentTime(a.currentTime);
        checkStop();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    a?.addEventListener("timeupdate", checkStop);
    return () => {
      cancelAnimationFrame(raf);
      a?.removeEventListener("timeupdate", checkStop);
    };
  }, []);

  const playFrom = useCallback((t: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = Math.min(Math.max(0, t), a.duration || 0);
    stopAtRef.current = null;
    a.play().catch(() => undefined);
  }, []);

  /** Play from t until stopT (used for in-word playback and scrubbing). */
  const playRangeFrom = useCallback((t: number, stopT: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = Math.min(Math.max(0, t), a.duration || 0);
    stopAtRef.current = stopT;
    a.play().catch(() => undefined);
  }, []);

  const pauseAudio = useCallback(() => {
    // a manual pause also stops the multi-word queue
    cancelQueuePlayback();
    audioRef.current?.pause();
  }, [cancelQueuePlayback]);

  const playWord = useCallback((start: number, end: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = start;
    stopAtRef.current = end;
    a.play().catch(() => undefined);
  }, []);

  const selectWord = useCallback(
    (i: number, multi = false) => {
      const w = analysis.words[i];
      if (multi) {
        // ctrl/cmd-click: toggle this word in the play queue
        setWordQueue((q) => (q.includes(i) ? q.filter((x) => x !== i) : [...q, i]));
      } else {
        setWordQueue([]);
      }
      cancelQueuePlayback();
      setSelectedWord(i);
      if (w && audioRef.current) {
        // gentle: play the word when selected from transcript/scatter
        playWord(w.start, w.end);
      }
    },
    [analysis.words, playWord, cancelQueuePlayback]
  );

  const navigateWord = useCallback(
    (dir: 1 | -1) => {
      if (selectedWord == null) return;
      const next = selectedWord + dir;
      if (next >= 0 && next < analysis.words.length) selectWord(next);
    },
    [selectedWord, analysis.words.length, selectWord]
  );

  /** Vowel-chart dot click: open the word and locate it in the transcript
   *  (highlights it there) — deliberately does not jump into audio. */
  const revealWord = useCallback((i: number) => {
    const w = analysis.words[i];
    if (!w) return;
    cancelQueuePlayback();
    setSelectedWord(i);
    setReveal((r) => ({ i, tick: (r?.tick ?? 0) + 1 }));
  }, [analysis.words, cancelQueuePlayback]);

  /** Open a compare panel as the primary word window (no playback). */
  const focusWord = useCallback((i: number) => {
    cancelQueuePlayback();
    setSelectedWord(i);
  }, [cancelQueuePlayback]);

  // ------------------------------------------------- play-queue controls ----
  const playQueueAll = useCallback(() => {
    if (!wordQueue.length) return;
    const first = wordsRef.current[wordQueue[0]];
    if (!first) return;
    const a = audioRef.current;
    if (!a) return;
    const q = { list: wordQueue, pos: 0 };
    queueRef.current = q;
    setQueuePlay(q);
    setSelectedWord(wordQueue[0]);
    a.currentTime = first.start;
    stopAtRef.current = first.end;
    a.play().catch(() => undefined);
  }, [wordQueue]);

  const stopQueuePlayback = useCallback(() => {
    cancelQueuePlayback();
    audioRef.current?.pause();
  }, [cancelQueuePlayback]);

  const removeQueueWord = useCallback(
    (i: number) => {
      setWordQueue((q) => q.filter((x) => x !== i));
      const qp = queueRef.current;
      if (!qp) return;
      const idx = qp.list.indexOf(i);
      if (idx === -1) return;
      const list = qp.list.filter((_, k) => k !== idx);
      if (!list.length) {
        cancelQueuePlayback();
        audioRef.current?.pause();
        return;
      }
      if (idx < qp.pos) {
        queueRef.current = { list, pos: qp.pos - 1 };
        setQueuePlay({ list, pos: qp.pos - 1 });
      } else if (idx > qp.pos) {
        queueRef.current = { list, pos: qp.pos };
        setQueuePlay({ list, pos: qp.pos });
      } else {
        // removed the word that is playing -> stop the queue
        cancelQueuePlayback();
        audioRef.current?.pause();
      }
    },
    [cancelQueuePlayback]
  );

  const clearQueue = useCallback(() => {
    setWordQueue([]);
    cancelQueuePlayback();
  }, [cancelQueuePlayback]);

  const matchedWordIdxs = useMemo(() => {
    if (!phonemeFilter) return new Set<number>();
    return new Set(
      analysis.words
        .filter((w) => w.phones.some((p) => p.ipa === phonemeFilter))
        .map((w) => w.i)
    );
  }, [analysis.words, phonemeFilter]);

  // all vowel instances for the vowel space chart. Diphthongs contribute
  // their two glide targets (onset dot + offset dot + dashed glide line),
  // monophthongs their steady-state centre.
  const vowelPoints: VowelPoint[] = useMemo(() => {
    const pts: VowelPoint[] = [];
    for (const w of analysis.words) {
      for (const p of w.phones) {
        if (p.type !== "vowel" || !p.formants) continue;
        if (DIPHTHONGS.has(p.ipa)) {
          const o = p.formants.onset;
          const e = p.formants.offset;
          if (o?.f1 && o?.f2) {
            pts.push({
              wordIndex: w.i, word: w.word, ipa: p.ipa,
              f1: o.f1, f2: o.f2,
              f1e: e?.f1 ?? undefined, f2e: e?.f2 ?? undefined,
              durMs: p.durMs,
            });
          }
        } else {
          const m = p.formants.mid;
          if (m?.f1 && m?.f2) {
            pts.push({
              wordIndex: w.i, word: w.word, ipa: p.ipa,
              f1: m.f1, f2: m.f2, durMs: p.durMs,
            });
          }
        }
      }
    }
    return pts;
  }, [analysis.words]);

  // vowels of the selected word for the word-level chart
  const wordVowelPoints: VowelPoint[] = useMemo(() => {
    if (selectedWord == null) return [];
    const w = analysis.words[selectedWord];
    if (!w) return [];
    return vowelPoints.filter((p) => p.wordIndex === w.i);
  }, [selectedWord, analysis.words, vowelPoints]);

  const stats = analysis.stats;

  const handleRemeasure = useCallback(
    async (hz: string) => {
      await onRemeasure(Number(hz));
    },
    [onRemeasure]
  );

  const applyCustomCeiling = useCallback(async () => {
    const v = Math.round(Number(customVal));
    if (!Number.isFinite(v) || v < CEILING_MIN || v > CEILING_MAX) {
      toast.error(`Custom ceiling must be between ${CEILING_MIN} and ${CEILING_MAX} Hz`);
      return;
    }
    setCustomOpen(false);
    await onRemeasure(v);
  }, [customVal, onRemeasure]);

  return (
    <div className="space-y-4">
      {/* header */}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-1" aria-hidden />
          New analysis
        </Button>
        <span className="font-semibold text-slate-800 truncate">{filename}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" className="gap-1">
            <Clock className="h-3 w-3" aria-hidden />
            {analysis.durationSec.toFixed(1)} s
          </Badge>
          <Badge variant="secondary" className="gap-1">
            <Type className="h-3 w-3" aria-hidden />
            {stats.wordCount} words
          </Badge>
          {stats.pitchMeanHz && (
            <Badge variant="secondary" className="gap-1">
              <AudioWaveform className="h-3 w-3" aria-hidden />
              mean F0 {Math.round(stats.pitchMeanHz)} Hz
            </Badge>
          )}
          <Badge variant="secondary">{stats.wordsPerMin} wpm</Badge>
        </div>
        <Popover
          open={customOpen}
          onOpenChange={(o) => {
            setCustomOpen(o);
            if (o) setCustomVal(String(analysis.formantMax));
          }}
        >
          <div className="ml-auto flex items-center gap-2">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8"
                  aria-label="How to use this view"
                  title="How to use this view"
                >
                  <CircleHelp className="h-4 w-4" aria-hidden />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-96">
                <div className="space-y-2 text-xs text-slate-600">
                  <div className="text-sm font-semibold text-slate-800">How to use</div>
                  <ul className="space-y-1.5 list-disc pl-4">
                    <li><b>Click a word</b> in the transcript to open it in the word window.</li>
                    <li><b>Ctrl/cmd-click</b> several words — they appear <b>side by side</b> in the “Comparing” section below and can be played in a row.</li>
                    <li><b>Filter by vowel</b> to highlight every word containing a sound.</li>
                    <li>On the vowel space, <b>click a dot</b> to locate its word in the transcript; dashed lines show diphthong glides.</li>
                    <li>On the figures: <b>hover</b> for Hz read-outs, <b>click</b> to play from a point, <b>hold &amp; drag</b> to select an interval.</li>
                    <li><b>Scroll</b> to zoom (at the cursor), <b>shift+drag</b> or the blue band to pan, buttons <b>in / sel / all</b> for Praat-style zooming.</li>
                    <li>Change the <b>formant ceiling</b> in the header and everything is re-measured.</li>
                  </ul>
                </div>
              </PopoverContent>
            </Popover>
            <span className="text-xs text-slate-500 flex items-center gap-1">
              <Gauge className="h-3.5 w-3.5" aria-hidden />
              Formant ceiling
            </span>
            <Select
              value={isPresetCeiling ? String(analysis.formantMax) : "custom"}
              onValueChange={(v) => {
                if (v === "custom") setCustomOpen(true);
                else handleRemeasure(v);
              }}
              disabled={remeasuring}
            >
              <SelectTrigger className="h-8 w-[150px]" aria-label="Formant ceiling">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="5000">5000 Hz (male)</SelectItem>
                <SelectItem value="5500">5500 Hz (female)</SelectItem>
                <SelectItem value="6000">6000 Hz (child)</SelectItem>
                <SelectItem value="custom">
                  {isPresetCeiling ? "Custom…" : `Custom · ${analysis.formantMax} Hz`}
                </SelectItem>
              </SelectContent>
            </Select>
            <PopoverTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label="Set a custom formant ceiling"
                disabled={remeasuring}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden />
              </Button>
            </PopoverTrigger>
            {remeasuring && <LoaderCircle className="h-4 w-4 animate-spin text-teal-700" aria-hidden />}
          </div>
          <PopoverContent align="end" className="w-80">
            <div className="space-y-3">
              <div className="text-sm font-semibold text-slate-800">Custom formant ceiling (Hz)</div>
              <Input
                type="number"
                min={CEILING_MIN}
                max={CEILING_MAX}
                step={10}
                value={customVal}
                onChange={(e) => setCustomVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applyCustomCeiling();
                }}
                aria-label="Custom formant ceiling in hertz"
              />
              <p className="text-xs text-slate-500">
                Praat “To Formant (burg)” ceiling. Presets: 5000 Hz (male) ·
                5500 Hz (female) · 6000 Hz (child). Any value between {CEILING_MIN} and{" "}
                {CEILING_MAX} Hz (the Nyquist limit of the 16 kHz analysis
                audio) can be used.
              </p>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setCustomOpen(false)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={applyCustomCeiling} disabled={remeasuring}>
                  Apply &amp; re-measure
                </Button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <audio
        ref={audioRef}
        src={`/api/analyses/${analysis.id}/audio`}
        preload="auto"
        className="hidden"
      />

      {/* two-column workspace */}
      <div className="grid lg:grid-cols-3 gap-4 items-start">
        <div className="lg:col-span-2 space-y-4 min-w-0">
          <OverviewCard
            analysis={analysis}
            audioRef={audioRef}
            selectedWord={selectedWord}
            matchedWordIdxs={matchedWordIdxs}
            currentTime={currentTime}
            onSeek={playFrom}
            onPlayRange={playRangeFrom}
          />
          <TranscriptCard
            analysis={analysis}
            selectedWord={selectedWord}
            onSelectWord={selectWord}
            phonemeFilter={phonemeFilter}
            onPhonemeFilter={setPhonemeFilter}
            queue={wordQueue}
            queuePlayingPos={queuePlay?.pos ?? null}
            reveal={reveal}
          />
        </div>
        <div className="space-y-4 min-w-0">
          {selectedWord != null ? (
            <WordDetail
              analysis={analysis}
              wordIndex={selectedWord}
              currentTime={currentTime}
              isPlaying={isPlaying}
              onPlayWord={playWord}
              onPlayRange={playRangeFrom}
              onPause={pauseAudio}
              onNavigate={navigateWord}
              queue={wordQueue}
              queuePlayingPos={queuePlay?.pos ?? null}
              onQueuePlay={playQueueAll}
              onQueueStop={stopQueuePlayback}
              onQueueRemove={removeQueueWord}
              onQueueClear={clearQueue}
            />
          ) : (
            <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
              Click a word in the transcript to see its spectrogram, formants
              in Hz, pitch and vowel chart.
            </div>
          )}
          <VowelChart
            title="Vowel space (all words)"
            analysis={analysis}
            points={vowelPoints}
            highlightIpa={phonemeFilter}
            selectedWord={selectedWord}
            onSelectWord={revealWord}
          />
          {wordVowelPoints.length > 0 && (
            <VowelChart
              title={`Vowels in “${analysis.words[selectedWord!]?.word ?? ""}”`}
              analysis={analysis}
              points={wordVowelPoints}
              selectedWord={selectedWord}
              compact
            />
          )}
        </div>
      </div>

      {/* all ctrl/cmd-clicked words, visible simultaneously for comparison */}
      {wordQueue.length >= 2 && (
        <WordCompare
          analysis={analysis}
          wordIndexes={wordQueue}
          playingIdx={queuePlay ? wordQueue[queuePlay.pos] ?? null : null}
          isPlaying={isPlaying}
          onPlayWord={playWord}
          onFocus={focusWord}
          onRemove={removeQueueWord}
          onQueuePlay={playQueueAll}
          onQueueStop={stopQueuePlayback}
          onQueueClear={clearQueue}
        />
      )}
    </div>
  );
}
