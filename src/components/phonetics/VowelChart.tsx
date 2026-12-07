"use client";

import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Toggle } from "@/components/ui/toggle";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { CircleHelp } from "lucide-react";
import type { Analysis, Word, PBRef } from "@/lib/phonetics-types";

export type VowelPoint = {
  wordIndex: number;
  word: string;
  ipa: string;
  f1: number;
  f2: number;
  /** Second glide target (diphthongs only): F1/F2 of the offset. */
  f1e?: number;
  f2e?: number;
  durMs: number;
};

type Props = {
  title: string;
  analysis: Analysis;
  points: VowelPoint[];
  highlightIpa?: string | null;
  selectedWord?: number | null;
  onSelectWord?: (i: number) => void;
  compact?: boolean;
};

const W = 380;
const H = 320;
const M = { left: 46, right: 12, top: 14, bottom: 40 };

const F1_MIN = 100;
const F1_MAX = 900;
const F2_MIN = 500;
const F2_MAX = 2700;

function x(f2: number) {
  const t = (f2 - F2_MIN) / (F2_MAX - F2_MIN);
  return M.left + (1 - t) * (W - M.left - M.right); // reversed: high F2 left
}
function y(f1: number) {
  const t = (f1 - F1_MIN) / (F1_MAX - F1_MIN);
  return H - M.bottom - t * (H - M.top - M.bottom); // inverted: low F1 top
}

/** IPA vowel quadrilateral in the F1-F2 plane with Peterson & Barney (1952) references. */
export default function VowelChart({
  title, analysis, points, highlightIpa, selectedWord, onSelectWord, compact,
}: Props) {
  const [refsSex, setRefsSex] = useState<"m" | "w">("m");
  const [showRefs, setShowRefs] = useState(true);

  const pb: PBRef[] = analysis.pb1952 || [];

  // trapezoid corners (approximate cardinal positions in F1/F2 space)
  const trapezoid = useMemo(() => {
    const pts = [
      [250, 2300], // i  (high front)
      [430, 2000], // e
      [660, 1800], // æ
      [850, 1600], // a
      [850, 950],  // ɑ
      [640, 1000], // ɒ
      [380, 900],  // ɔ
      [260, 850],  // u (high back)
    ];
    return pts.map(([f1, f2]) => `${x(f2)},${y(f1)}`).join(" ");
  }, []);

  const f1Ticks = [200, 400, 600, 800];
  const f2Ticks = [2500, 2000, 1500, 1000, 600];

  return (
    <Card className="border-slate-200">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between w-full gap-2">
          <CardTitle className="text-base">{title}</CardTitle>
          <div className="flex items-center gap-1.5">
            {!compact && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label="How vowel points are measured"
                    title="How vowel points are measured"
                  >
                    <CircleHelp className="h-4 w-4" aria-hidden />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-96">
                  <div className="space-y-2 text-xs text-slate-600">
                    <div className="text-sm font-semibold text-slate-800">
                      How a dot is placed
                    </div>
                    <p>
                      Every vowel is measured with Praat’s <b>Burg formant tracker</b> (25 ms
                      window, 50 Hz pre-emphasis, 5 poles; ceiling set in the header). Each
                      dot is <b>not</b> an average and <b>not</b> a median over the whole
                      vowel — it is the <b>median of a ~30 ms three-frame neighbourhood
                      around the “steadiest” frame</b> of the vowel.
                    </p>
                    <p>
                      <b>Steady-state detector:</b> frames are sampled every 10 ms across the
                      vowel’s central span; each frame is scored by how little F1/F2 moves
                      across its 3-frame neighbourhood plus how narrow its bandwidths are,
                      and the flattest, best-defined frame wins — the same thing a Praat
                      user eyeballs when picking a measurement point.
                    </p>
                    <p>
                      <b>Diphthongs</b> (/eɪ aɪ ɔɪ əʊ aʊ ɪə eə ʊə/) are measured twice with
                      the same detector — once for the <b>onset</b> target (searched over the
                      first three quarters) and once for the <b>offset</b> target (last two
                      thirds). The dot marks the onset; the dashed line is the glide to the
                      offset target.
                    </p>
                    <p>
                      Axes are raw hertz: x = F2 reversed (front vowels left), y = F1
                      inverted (close vowels top) — the classic F1–F2 vowel plane. The
                      hollow diamonds are Peterson &amp; Barney (1952) hVd reference means.
                    </p>
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <Toggle
              size="sm"
              variant="outline"
              pressed={showRefs}
              onPressedChange={setShowRefs}
              className="h-7 px-2 text-xs"
              aria-label="Toggle reference vowels"
            >
              P&amp;B 1952
            </Toggle>
            {showRefs && (
              <Toggle
                size="sm"
                variant="outline"
                pressed={refsSex === "w"}
                onPressedChange={(v) => setRefsSex(v ? "w" : "m")}
                className="h-7 px-2 text-xs"
                aria-label="Toggle reference sex"
              >
                {refsSex === "m" ? "men" : "women"}
              </Toggle>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pb-3">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto select-none"
          role="img"
          aria-label="Vowel chart in F1-F2 hertz plane"
        >
          {/* grid */}
          {f1Ticks.map((f1) => (
            <g key={`f1-${f1}`}>
              <line x1={M.left} x2={W - M.right} y1={y(f1)} y2={y(f1)} stroke="#e2e8f0" strokeWidth="1" />
              <text x={M.left - 6} y={y(f1) + 3} textAnchor="end" fontSize="9" fill="#94a3b8">
                {f1}
              </text>
            </g>
          ))}
          {f2Ticks.map((f2) => (
            <g key={`f2-${f2}`}>
              <line x1={x(f2)} x2={x(f2)} y1={M.top} y2={H - M.bottom} stroke="#e2e8f0" strokeWidth="1" />
              <text x={x(f2)} y={H - M.bottom + 12} textAnchor="middle" fontSize="9" fill="#94a3b8">
                {f2}
              </text>
            </g>
          ))}
          <text x={12} y={(H - M.bottom + M.top) / 2} fontSize="10" fill="#64748b" textAnchor="middle" transform={`rotate(-90 12 ${(H - M.bottom + M.top) / 2})`}>
            F1 (Hz)
          </text>
          <text x={(W - M.right + M.left) / 2} y={H - 6} fontSize="10" fill="#64748b" textAnchor="middle">
            F2 (Hz)
          </text>

          {/* trapezoid */}
          <polygon
            points={trapezoid}
            fill="none"
            stroke="#cbd5e1"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          {/* cardinal labels */}
          <text x={x(2300) + 2} y={y(250) - 2} fontSize="10" fill="#94a3b8" fontStyle="italic">front</text>
          <text x={x(850) - 2} y={y(250) - 2} fontSize="10" fill="#94a3b8" fontStyle="italic" textAnchor="end">back</text>
          <text x={M.left - 10} y={y(250) - 6} fontSize="10" fill="#94a3b8" fontStyle="italic">close</text>
          <text x={M.left - 10} y={y(850) + 12} fontSize="10" fill="#94a3b8" fontStyle="italic">open</text>

          {/* P&B reference vowels */}
          {showRefs &&
            pb.map((r) => {
              const f1 = refsSex === "m" ? r.f1m : r.f1w;
              const f2 = refsSex === "m" ? r.f2m : r.f2w;
              return (
                <g key={r.kw}>
                  <rect
                    x={x(f2) - 3}
                    y={y(f1) - 3}
                    width="6"
                    height="6"
                    transform={`rotate(45 ${x(f2)} ${y(f1)})`}
                    fill="none"
                    stroke="#94a3b8"
                    strokeWidth="1"
                  />
                  <text x={x(f2) + 6} y={y(f1) + 3} fontSize="9" fill="#94a3b8">
                    {r.kw}
                  </text>
                </g>
              );
            })}

          {/* measured vowels */}
          {points.map((p, i) => {
            const isHi = highlightIpa ? p.ipa === highlightIpa : true;
            const isSelWord = selectedWord != null && p.wordIndex === selectedWord;
            const color = isHi ? "#0f766e" : "#cbd5e1";
            const hasGlide = p.f1e != null && p.f2e != null;
            return (
              <g
                key={`${p.wordIndex}-${i}`}
                style={{ cursor: onSelectWord ? "pointer" : "default" }}
                onClick={() => onSelectWord?.(p.wordIndex)}
              >
                <title>{`${p.word} /${p.ipa}/ — ${hasGlide ? `onset F1 ${Math.round(p.f1)} Hz, F2 ${Math.round(p.f2)} Hz → offset F1 ${Math.round(p.f1e!)} Hz, F2 ${Math.round(p.f2e!)} Hz` : `F1 ${Math.round(p.f1)} Hz, F2 ${Math.round(p.f2)} Hz`} (${p.durMs} ms)`}</title>
                {/* diphthong glide: thin line from onset to offset target */}
                {hasGlide && (
                  <line
                    x1={x(p.f2)}
                    y1={y(p.f1)}
                    x2={x(p.f2e!)}
                    y2={y(p.f1e!)}
                    stroke={isHi ? color : "#cbd5e1"}
                    strokeWidth={isSelWord ? 2 : 1.2}
                    strokeOpacity={isHi ? 0.75 : 0.5}
                    strokeDasharray="3 2"
                  />
                )}
                <circle
                  cx={x(p.f2)}
                  cy={y(p.f1)}
                  r={isSelWord ? 7 : isHi ? 5 : 3.5}
                  fill={isHi ? color : "#e2e8f0"}
                  fillOpacity={isHi ? 0.85 : 1}
                  stroke={isSelWord ? "#115e59" : color}
                  strokeWidth={isSelWord ? 2 : 1}
                />
                {/* second glide target of a diphthong */}
                {hasGlide && (
                  <circle
                    cx={x(p.f2e!)}
                    cy={y(p.f1e!)}
                    r={isSelWord ? 5.5 : isHi ? 4 : 3}
                    fill={isHi ? color : "#e2e8f0"}
                    fillOpacity={isHi ? 0.55 : 1}
                    stroke={isSelWord ? "#115e59" : color}
                    strokeWidth={isSelWord ? 1.5 : 1}
                  />
                )}
                {isHi && (
                  <text
                    x={x(p.f2) + 8}
                    y={y(p.f1) + 3}
                    fontSize="11"
                    fill="#134e4a"
                    fontFamily="monospace"
                  >
                    {p.ipa}
                  </text>
                )}
              </g>
            );
          })}
          {points.length === 0 && (
            <text x={W / 2} y={H / 2} textAnchor="middle" fontSize="11" fill="#94a3b8">
              no vowels to plot
            </text>
          )}
        </svg>
        {!compact && (
          <p className="text-[10px] text-slate-400 mt-1">
            Reference diamonds: mean F1/F2 of Peterson &amp; Barney (1952) hVd words.
            Dashed lines are diphthong glides (onset→offset). Click a point to
            locate its word in the transcript.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
