"""Energy-based voice activity detection and region splitting.

Produces speech regions (start, end) in seconds from a 16 kHz mono signal:
  1. Frame the signal (25 ms window, 10 ms hop), compute dB energy.
  2. Threshold relative to the 10th/99th percentile energies.
  3. Merge short gaps, drop blips, pad regions, then split any region longer
     than ~18 s at its lowest-energy interior window (keeps CTC chunks small).
"""

from __future__ import annotations

from typing import List

import numpy as np

SR = 16000
FRAME_LEN = int(0.025 * SR)
HOP = int(0.010 * SR)
MERGE_GAP = 0.30     # gaps shorter than this are inside speech
MIN_REGION = 0.15    # regions shorter than this are dropped
PAD = 0.06           # padding added to each region side
MAX_REGION = 18.0    # split longer regions (memory / attention budget)


def frame_db(x: np.ndarray) -> np.ndarray:
    """Frame-wise dB energy (relative to full-scale)."""
    n = max(1 + (len(x) - FRAME_LEN) // HOP, 1)
    frames = np.lib.stride_tricks.as_strided(
        x, shape=(n, FRAME_LEN), strides=(x.strides[0] * HOP, x.strides[0])
    ).copy()
    energy = np.mean(frames.astype(np.float64) ** 2, axis=1)
    db = 10.0 * np.log10(energy + 1e-12)
    return db


def _threshold(db: np.ndarray) -> float:
    peak = np.percentile(db, 99)
    floor = np.percentile(db, 10)
    # at least 8 dB above the noise floor, at most 38 dB below the peak
    return max(floor + 8.0, peak - 38.0)


def _merge_and_pad(mask: np.ndarray, hop: float) -> List[List[float]]:
    regions: List[List[float]] = []
    i = 0
    n = len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j + 1 < n and (mask[j + 1] or _gap_len(mask, j + 1) <= MERGE_GAP):
                j += 1
            regions.append([i * hop, (j) * hop + FRAME_LEN / SR])
            i = j + 1
        else:
            i += 1
    return regions


def _gap_len(mask: np.ndarray, from_idx: int) -> float:
    """Length of the silent gap starting at from_idx (in seconds)."""
    j = from_idx
    while j < len(mask) and not mask[j]:
        j += 1
    return (j - from_idx) * (HOP / SR)


def vad_regions(x: np.ndarray, sr: int = SR) -> List[dict]:
    """Return speech regions as [{'start': s, 'end': e}, ...]."""
    hop = HOP / SR
    db = frame_db(x)
    thr = _threshold(db)
    mask = db > thr

    regions = _merge_and_pad(mask, hop)
    # drop tiny regions
    regions = [r for r in regions if r[1] - r[0] >= MIN_REGION]
    # pad
    padded = []
    for r in regions:
        padded.append([max(0.0, r[0] - PAD), min(len(x) / SR, r[1] + PAD)])
    # merge overlaps introduced by padding
    merged: List[List[float]] = []
    for r in padded:
        if merged and r[0] <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], r[1])
        else:
            merged.append(r)

    # split long regions at the quietest interior window
    final: List[List[float]] = []
    for r in merged:
        pieces = _split_long(x, r)
        final.extend(pieces)

    return [{"start": a, "end": b} for a, b in final]


def _split_long(x: np.ndarray, region: List[float]) -> List[List[float]]:
    if region[1] - region[0] <= MAX_REGION:
        return [region]
    db = frame_db(x)
    hop = HOP / SR
    pieces: List[List[float]] = []
    cur_a = region[0]
    while region[1] - cur_a > MAX_REGION * 1.25:
        # search the quietest 160 ms window in the middle 70% of [cur_a+4s, cur_a+MAX]
        search_a = cur_a + 0.35 * MAX_REGION
        search_b = cur_a + 0.95 * MAX_REGION
        i0, i1 = int(search_a / hop), int(search_b / hop)
        win = int(0.16 / hop)
        if i1 + win >= len(db):
            break
        sums = np.convolve(db[i0:i1 + win], np.ones(win), "valid")
        k = int(np.argmin(sums)) + i0
        cut = k * hop
        pieces.append([cur_a, cut])
        cur_a = cut
    pieces.append([cur_a, region[1]])
    return pieces
