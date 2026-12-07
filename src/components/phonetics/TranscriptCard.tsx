"use client";

import { useEffect, useMemo, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Analysis, Word } from "@/lib/phonetics-types";
import { VOWELS, CONSONANTS, fmtHz } from "@/lib/phonetics-consts";

/** Signal from the vowel chart: scroll this word into view and flash it. */
export type RevealSignal = { i: number; tick: number } | null;

type Props = {
  analysis: Analysis;
  selectedWord: number | null;
  onSelectWord: (i: number, multi?: boolean) => void;
  phonemeFilter: string | null;
  onPhonemeFilter: (ipa: string | null) => void;
  /** Word indexes in the multi-word play queue (ctrl-click to build). */
  queue: number[];
  /** Position of the currently playing word inside the queue, if playing. */
  queuePlayingPos: number | null;
  /** Scroll + flash this word (set when a vowel-chart dot is clicked). */
  reveal: RevealSignal;
};

export default function TranscriptCard({
  analysis, selectedWord, onSelectWord, phonemeFilter, onPhonemeFilter,
  queue, queuePlayingPos, reveal,
}: Props) {
  const words = analysis.words;
  const bodyRef = useRef<HTMLDivElement>(null);

  // vowel-chart click: scroll the word into view and flash it. The flash is
  // imperative (CSS class toggling) rather than component state: the signal
  // is a one-shot external event and the class carries no render logic.
  useEffect(() => {
    if (!reveal) return;
    const el = bodyRef.current?.querySelector<HTMLElement>(
      `[data-word-i="${reveal.i}"]`
    );
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("word-reveal-flash");
    void el.offsetWidth; // force reflow so re-triggering restarts the animation
    el.classList.add("word-reveal-flash");
    const t = setTimeout(() => el.classList.remove("word-reveal-flash"), 1600);
    return () => clearTimeout(t);
  }, [reveal]);

  const matches = useMemo(() => {
    if (!phonemeFilter) return [];
    return words.filter((w) => w.phones.some((p) => p.ipa === phonemeFilter));
  }, [words, phonemeFilter]);

  const matchStats = useMemo(() => {
    if (!phonemeFilter || matches.length === 0) return null;
    const f1s: number[] = [];
    const f2s: number[] = [];
    const durs: number[] = [];
    for (const w of matches) {
      for (const p of w.phones) {
        if (p.ipa === phonemeFilter && p.formants?.mid?.f1 && p.formants?.mid?.f2) {
          f1s.push(p.formants.mid.f1);
          f2s.push(p.formants.mid.f2);
          durs.push(p.durMs);
        }
      }
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return { n: matches.length, f1: mean(f1s), f2: mean(f2s), dur: mean(durs) };
  }, [matches, phonemeFilter]);

  const matchedIdxs = useMemo(() => new Set(matches.map((w) => w.i)), [matches]);
  const queueSet = useMemo(() => new Set(queue), [queue]);
  const queueCurrent = queuePlayingPos != null ? queue[queuePlayingPos] : null;

  return (
    <Card className="border-slate-200">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">
          Transcript — click a word to inspect it
          <span className="ml-2 text-xs font-normal text-slate-400">
            ctrl/cmd-click to select several words — they open side by side below and can be played in a row
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* vowel filter */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Filter by vowel
            </span>
            {phonemeFilter && (
              <button
                className="text-xs text-teal-700 hover:underline"
                onClick={() => onPhonemeFilter(null)}
              >
                clear filter
              </button>
            )}
          </div>
          <TooltipProvider delayDuration={150}>
            <div className="flex flex-wrap gap-1.5">
              {VOWELS.map((v) => {
                const count = words.filter((w) =>
                  w.phones.some((p) => p.ipa === v.ipa)
                ).length;
                return (
                  <Tooltip key={v.ipa}>
                    <TooltipTrigger asChild>
                      <Toggle
                        size="sm"
                        pressed={phonemeFilter === v.ipa}
                        onPressedChange={(v2) => onPhonemeFilter(v2 ? v.ipa : null)}
                        disabled={count === 0}
                        variant="outline"
                        className="h-8 px-2.5 font-mono data-[state=on]:bg-teal-700 data-[state=on]:text-white"
                        aria-label={`Filter by vowel ${v.ipa} (${v.set})`}
                      >
                        {v.ipa}
                        <span className="text-[10px] opacity-60 ml-1">{count || ""}</span>
                      </Toggle>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      <span className="font-mono">/{v.ipa}/</span> · {v.set}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </TooltipProvider>
          <details className="group">
            <summary className="text-xs text-slate-400 cursor-pointer select-none hover:text-slate-600">
              consonants
            </summary>
            <div className="flex flex-wrap gap-1.5 pt-2">
              {CONSONANTS.map((c) => {
                const count = words.filter((w) =>
                  w.phones.some((p) => p.ipa === c)
                ).length;
                if (count === 0) return null;
                return (
                  <Toggle
                    key={c}
                    size="sm"
                    pressed={phonemeFilter === c}
                    onPressedChange={(v) => onPhonemeFilter(v ? c : null)}
                    variant="outline"
                    className="h-7 px-2 font-mono text-xs data-[state=on]:bg-slate-700 data-[state=on]:text-white"
                    aria-label={`Filter by consonant ${c}`}
                  >
                    {c}
                    <span className="text-[10px] opacity-60 ml-1">{count}</span>
                  </Toggle>
                );
              })}
            </div>
          </details>
        </div>

        {/* match summary */}
        {phonemeFilter && matchStats && (
          <div className="rounded-lg border border-teal-200 bg-teal-50/60 p-3 space-y-2">
            <div className="flex items-center gap-2 text-sm text-slate-700">
              <span className="font-mono font-semibold">/{phonemeFilter}/</span>
              <span>
                found in <b>{matchStats.n}</b> {matchStats.n === 1 ? "word" : "words"}
              </span>
              {matchStats.f1 && matchStats.f2 && (
                <Badge variant="secondary" className="gap-1">
                  mean F1 {Math.round(matchStats.f1)} Hz · F2 {Math.round(matchStats.f2)} Hz
                </Badge>
              )}
              {matchStats.dur && (
                <Badge variant="secondary">mean dur {Math.round(matchStats.dur)} ms</Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {matches.map((w) => {
                const p = w.phones.find((ph) => ph.ipa === phonemeFilter);
                return (
                  <button
                    key={w.i}
                    onClick={() => onSelectWord(w.i)}
                    className={`rounded-md border px-2 py-0.5 text-sm transition-colors ${
                      selectedWord === w.i
                        ? "bg-teal-700 text-white border-teal-700"
                        : "bg-white border-slate-300 hover:border-teal-600 text-slate-800"
                    }`}
                  >
                    {w.word}
                    {p?.formants?.mid?.f1 && p?.formants?.mid?.f2 && (
                      <span className="ml-1.5 text-[10px] tabular-nums opacity-70">
                        {Math.round(p.formants.mid.f1)}/{Math.round(p.formants.mid.f2)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* transcript */}
        <div ref={bodyRef} className="leading-relaxed text-[15px] max-h-[420px] overflow-y-auto">
          {words.map((w) => {
            const isMatch = matchedIdxs.has(w.i);
            const isSel = selectedWord === w.i;
            const isQueued = queueSet.has(w.i);
            const isQueueCurrent = queueCurrent === w.i;
            return (
              <span key={w.i} className="inline-block mr-1.5 mb-1.5">
                <button
                  data-word-i={w.i}
                  onClick={(e) => onSelectWord(w.i, e.ctrlKey || e.metaKey)}
                  className={`rounded-md px-1.5 py-0.5 transition-all ${
                    isQueueCurrent
                      ? "bg-teal-700 text-white font-medium ring-2 ring-teal-400"
                      : isSel
                        ? "bg-teal-700 text-white font-medium"
                        : isQueued
                          ? "bg-white text-teal-900 ring-1 ring-teal-600 hover:ring-2"
                          : isMatch
                            ? "bg-teal-100 text-teal-900 ring-1 ring-teal-600"
                            : "hover:bg-slate-100 text-slate-800"
                  }`}
                  title={`${w.display} · ${w.durMs} ms${isQueued ? " · in comparison / play queue" : ""}`}
                >
                  {w.word}
                </button>
              </span>
            );
          })}
          {words.length === 0 && (
            <span className="text-slate-400">No aligned words.</span>
          )}
        </div>

        {analysis.warnings?.length > 0 && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2">
            {analysis.warnings.join(" · ")}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
