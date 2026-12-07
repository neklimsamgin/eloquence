"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type View = { t0: number; t1: number };

function sameView(a: View | null, b: View | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.t0 === b.t0 && a.t1 === b.t1;
}

/**
 * Zoom window state with eased (animated) transitions, so zooming feels
 * smooth instead of jumping. `null` means "the whole window is visible".
 *
 * Two views are tracked:
 *  - the *visual* `view` (React state, animated towards the target — this is
 *    what rendering uses), and
 *  - the *logical* window (a ref, committed synchronously by animateTo /
 *    setInstant — this is what zoom/pan arithmetic must use).
 *
 * The logical window matters because wheel / trackpad gestures fire many
 * events before React re-renders. Computing each step from the *visual*
 * state (a stale closure) collapses a burst of N scroll events into a single
 * zoom step — trackpads then feel like the zoom "does nothing". Computing
 * from the logical window makes every event compound correctly.
 *
 * - animateTo(target | null) — glide to the target window (~240 ms, ease-out);
 *   a null target glides back to the full span and then clears the view.
 * - setInstant(target | null) — jump without animation (drag-pan, scrubbing).
 * - getLogical() — the currently committed window (null = full span).
 */
export function useSmoothView(full: View | null, durationMs = 240) {
  const [view, setView] = useState<View | null>(null);
  const rafRef = useRef(0);
  const animRef = useRef<{
    f0: number; f1: number; t0: number; t1: number;
    endNull: boolean; start: number;
  } | null>(null);
  // logically committed window (null = full span); updated synchronously
  const logicalRef = useRef<View | null>(null);

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    animRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const animateTo = useCallback(
    (target: View | null) => {
      if (!full) return;
      // no logical change: keep gliding / stay put instead of restarting
      if (sameView(logicalRef.current, target)) {
        if (animRef.current) return;
        if (!sameView(view, target)) setView(target);
        return;
      }
      logicalRef.current = target;
      stop();
      const from0 = view?.t0 ?? full.t0;
      const from1 = view?.t1 ?? full.t1;
      if (
        durationMs <= 0 ||
        (from0 === (target?.t0 ?? full.t0) && from1 === (target?.t1 ?? full.t1))
      ) {
        setView(target);
        return;
      }
      animRef.current = {
        f0: from0,
        f1: from1,
        t0: target ? target.t0 : full.t0,
        t1: target ? target.t1 : full.t1,
        endNull: !target,
        start: performance.now(),
      };
      const step = () => {
        const a = animRef.current;
        if (!a) return;
        const k = Math.min(1, (performance.now() - a.start) / durationMs);
        const e = 1 - Math.pow(1 - k, 3); // easeOutCubic
        if (k >= 1) {
          setView(a.endNull ? null : { t0: a.t0, t1: a.t1 });
          animRef.current = null;
          rafRef.current = 0;
          return;
        }
        setView({ t0: a.f0 + (a.t0 - a.f0) * e, t1: a.f1 + (a.t1 - a.f1) * e });
        rafRef.current = requestAnimationFrame(step);
      };
      rafRef.current = requestAnimationFrame(step);
    },
    [full, view, durationMs, stop]
  );

  const setInstant = useCallback(
    (target: View | null) => {
      logicalRef.current = target;
      stop();
      setView(target);
    },
    [stop]
  );

  /** The committed window (null = full span) — use for zoom/pan arithmetic. */
  const getLogical = useCallback(() => logicalRef.current, []);

  return { view, animateTo, setInstant, getLogical };
}
