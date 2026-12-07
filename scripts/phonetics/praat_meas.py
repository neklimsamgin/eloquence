"""Praat-based acoustic measurements via praat-parselmouth.

Wraps Formant (burg), Pitch (autocorrelation) and Intensity analysis and
provides point measurements (formants/bandwidths at vowel midpoints, pitch
stats per word) plus tracks sampled every 10 ms for plotting and hover
read-outs. Parameters follow Praat defaults except where noted.
"""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

import numpy as np
import parselmouth

PITCH_FLOOR = 75.0
PITCH_CEIL = 600.0
FORMANT_WINDOW = 0.025
PRE_EMPHASIS = 50
NUM_FORMANTS = 5
INTENSITY_MIN_PITCH = 100.0


def _num(x) -> Optional[float]:
    try:
        v = float(x)
        if math.isnan(v) or math.isinf(v) or v <= 0.0:
            return None
        return v
    except Exception:
        return None


class PraatAnalyzer:
    def __init__(self, wav_path: str, max_formant: float = 5500.0):
        self.snd = parselmouth.Sound(wav_path)
        self.max_formant = max_formant
        self.formant = parselmouth.praat.call(
            self.snd, "To Formant (burg)", 0.0, NUM_FORMANTS,
            float(max_formant), FORMANT_WINDOW, PRE_EMPHASIS,
        )
        self.pitch = parselmouth.praat.call(
            self.snd, "To Pitch", 0.0, PITCH_FLOOR, PITCH_CEIL
        )
        self.intensity = parselmouth.praat.call(
            self.snd, "To Intensity", INTENSITY_MIN_PITCH, 0.0, True
        )
        self.duration = self.snd.get_total_duration()
        self.x = self.snd.xs()  # sample times

    # -- point queries -------------------------------------------------------

    def formants_at(self, t: float) -> Dict[str, Optional[float]]:
        out: Dict[str, Optional[float]] = {}
        for n in range(1, 5):
            f = _num(parselmouth.praat.call(
                self.formant, "Get value at time", n, t, "Hertz", "Linear"))
            out[f"f{n}"] = round(f, 1) if f is not None else None
        for n in range(1, 3):
            b = _num(parselmouth.praat.call(
                self.formant, "Get bandwidth at time", n, t, "Hertz", "Linear"))
            out[f"b{n}"] = round(b, 1) if b is not None else None
        return out

    def formants_steady(self, t0: float, t1: float) -> Dict[str, Optional[float]]:
        """Formants at the steadiest point inside [t0, t1].

        Alignment boundaries often start inside the consonant transition, so a
        fixed fraction of the vowel can land on unstable frames (wide
        bandwidths, rapidly moving F1/F2). This picks the frame whose
        3-frame neighbourhood has the least formant movement and the
        narrowest bandwidths — the same thing a Praat user eyeballs — and
        returns the median of that neighbourhood.
        """
        t0 = max(0.0, t0)
        t1 = min(self.duration, t1)
        frames: List[Tuple[float, Dict[str, Optional[float]]]] = []
        for t in np.arange(t0, t1, 0.01):
            v = self.formants_at(float(t))
            if v.get("f1") is not None:
                frames.append((float(t), v))
        keys = ("f1", "f2", "f3", "f4", "b1", "b2")

        def median_of(sel: List[Dict[str, Optional[float]]]) -> Dict[str, Optional[float]]:
            cols: Dict[str, List[float]] = {}
            for v in sel:
                for k in keys:
                    x = v.get(k)
                    if x is not None:
                        cols.setdefault(k, []).append(x)
            return {
                k: round(float(np.median(cols[k])), 1) if cols.get(k) else None
                for k in keys
            }

        n = len(frames)
        if n == 0:
            return self.formants_at((t0 + t1) / 2)
        if n < 3:
            return median_of([v for _, v in frames])

        def score(i: int) -> float:
            a = frames[max(0, i - 1)][1]
            b = frames[i][1]
            c = frames[min(n - 1, i + 1)][1]
            s = 0.0
            for k, scale in (("f1", 150.0), ("f2", 350.0)):
                va, vc = a.get(k), c.get(k)
                if va is not None and vc is not None:
                    s += abs(vc - va) / scale
            bw = (b.get("b1") or 0.0) + (b.get("b2") or 0.0)
            s += bw / 1500.0
            return s

        best = min(range(n), key=score)
        lo, hi = max(0, best - 1), min(n, best + 2)
        return median_of([v for _, v in frames[lo:hi]])

    def pitch_median_over(self, t0: float, t1: float) -> Optional[float]:
        t0 = max(0.0, t0)
        t1 = min(self.duration, t1)
        vals = []
        for t in np.arange(t0, t1, 0.01):
            v = self.pitch_at(float(t))
            if v is not None:
                vals.append(v)
        if not vals:
            return None
        return round(float(np.median(vals)), 1)

    def pitch_at(self, t: float) -> Optional[float]:
        v = _num(parselmouth.praat.call(
            self.pitch, "Get value at time", t, "Hertz", "Linear"))
        return round(v, 1) if v is not None else None

    def intensity_mean(self, t0: float, t1: float) -> Optional[float]:
        t0 = max(0.0, t0)
        t1 = min(self.duration, t1)
        if t1 <= t0:
            return None
        vals = []
        for t in np.arange(t0, t1, 0.01):
            v = _num(parselmouth.praat.call(
                self.intensity, "Get value at time", float(t), "Linear"))
            if v is not None:
                vals.append(v)
        if not vals:
            return None
        return round(float(np.mean(vals)), 1)

    # -- tracks ---------------------------------------------------------------

    def track(self, t0: float, t1: float, dt: float = 0.01) -> Dict[str, list]:
        t0 = max(0.0, t0)
        t1 = min(self.duration, t1)
        times = np.arange(t0, t1, dt)
        f = [[] for _ in range(4)]
        pitch: List[Optional[float]] = []
        for t in times:
            for n in range(1, 5):
                v = _num(parselmouth.praat.call(
                    self.formant, "Get value at time", n, float(t), "Hertz", "Linear"))
                f[n - 1].append(round(v) if v is not None else None)
            pv = _num(parselmouth.praat.call(
                self.pitch, "Get value at time", float(t), "Hertz", "Linear"))
            pitch.append(round(pv, 1) if pv is not None else None)
        return {
            "t": [round(float(t), 3) for t in times],
            "f1": f[0], "f2": f[1], "f3": f[2], "f4": f[3],
            "pitch": pitch,
        }

    def listing_frames(self, t0: float, t1: float) -> List[dict]:
        """Praat-style Formant listing for frames within [t0, t1].

        One row per analysis frame (exactly what Praat's Formant "Listing"
        button shows): time, F1..F5 in Hz with bandwidths B1..B5, missing
        formants as None (Praat prints "--undefined--").
        """
        t0 = max(0.0, t0)
        t1 = min(self.duration, t1)
        i0 = max(1, math.ceil(self.formant.get_frame_number_from_time(t0)))
        i1 = min(self.formant.n_frames,
                 math.floor(self.formant.get_frame_number_from_time(t1)))
        rows: List[dict] = []
        for i in range(i0, i1 + 1):
            t = float(self.formant.get_time_from_frame_number(i))
            f: List[Optional[float]] = []
            b: List[Optional[float]] = []
            for n in range(1, NUM_FORMANTS + 1):
                fv = _num(parselmouth.praat.call(
                    self.formant, "Get value at time", n, t, "Hertz", "Linear"))
                bv = _num(parselmouth.praat.call(
                    self.formant, "Get bandwidth at time", n, t, "Hertz", "Linear"))
                f.append(round(fv, 4) if fv is not None else None)
                b.append(round(bv, 4) if bv is not None else None)
            rows.append({"t": round(t, 6), "f": f, "b": b})
        return rows

    def listing_meta(self) -> Dict[str, float]:
        """Analysis settings shown next to the listing (as Praat reports)."""
        return {
            "timeStep": round(float(self.formant.get_time_step()), 6),
            "window": FORMANT_WINDOW,
            "preEmphasis": PRE_EMPHASIS,
            "numFormants": NUM_FORMANTS,
        }

    def pitch_stats(self, t0: float, t1: float) -> Dict[str, Optional[float]]:
        t0 = max(0.0, t0)
        t1 = min(self.duration, t1)
        vals = []
        for t in np.arange(t0, t1, 0.01):
            v = self.pitch_at(float(t))
            if v is not None:
                vals.append(v)
        if not vals:
            return {"mean": None, "min": None, "max": None}
        return {
            "mean": round(float(np.mean(vals)), 1),
            "min": round(float(np.min(vals)), 1),
            "max": round(float(np.max(vals)), 1),
        }

    def overall_pitch_stats(self) -> Dict[str, Optional[float]]:
        return self.pitch_stats(0.0, self.duration)
