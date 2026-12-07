"""Compact spectrogram patches for client-side canvas rendering.

Returns uint8 dB-normalized spectrogram bins (50 dB dynamic range, Gaussian
window, dark = high energy) plus an int16 waveform slice, base64-encoded,
so the browser can draw fully interactive Praat-style panels with hover
time/Hz/formant read-outs.
"""

from __future__ import annotations

import base64
import json
import math
import os

import numpy as np
import parselmouth

MAX_FREQ = 5000
DYNAMIC_RANGE_DB = 50.0
WINDOW_LEN = 0.005
TIME_STEP = 0.002
FREQ_ROWS = 250  # 20 Hz steps over 0..5000 Hz


def spectrogram_bins(snd: parselmouth.Sound, t0: float, t1: float,
                     max_time_bins: int) -> dict:
    part = snd.extract_part(from_time=t0, to_time=t1, preserve_times=True)
    sg = part.to_spectrogram(
        window_length=WINDOW_LEN,
        maximum_frequency=MAX_FREQ,
        time_step=TIME_STEP,
    )
    power = np.array(sg.values, dtype=float)
    if power.size == 0:
        power = np.zeros((FREQ_ROWS, 8))

    db = 10.0 * np.log10(power + 1e-12)
    db_max = db.max()
    norm = np.clip((db - (db_max - DYNAMIC_RANGE_DB)) / DYNAMIC_RANGE_DB, 0.0, 1.0)

    # frequency rows -> fixed FREQ_ROWS by index pooling
    if norm.shape[0] != FREQ_ROWS:
        idx = np.linspace(0, norm.shape[0] - 1, FREQ_ROWS).round().astype(int)
        norm = norm[idx, :]

    # time columns -> cap
    stride = max(1, math.ceil(norm.shape[1] / max_time_bins))
    norm = norm[:, ::stride]

    u8 = np.ascontiguousarray((norm * 255.0).round().astype(np.uint8))
    return {
        "t0": round(float(sg.xmin), 4),
        "t1": round(float(sg.xmax), 4),
        "fmax": MAX_FREQ,
        "nfreq": int(u8.shape[0]),
        "ntime": int(u8.shape[1]),
        "bins": base64.b64encode(u8.tobytes()).decode("ascii"),
    }


def waveform_slice(snd: parselmouth.Sound, t0: float, t1: float,
                   max_points: int = 4000) -> dict:
    part = snd.extract_part(from_time=t0, to_time=t1, preserve_times=True)
    vals = np.asarray(part.values)[0]
    if len(vals) > max_points:
        idx = np.linspace(0, len(vals) - 1, max_points).round().astype(int)
        vals = vals[idx]
    pcm = np.ascontiguousarray(np.clip(vals, -1.0, 1.0) * 32767.0).astype(np.int16)
    return {
        "n": int(len(pcm)),
        "data": base64.b64encode(pcm.tobytes()).decode("ascii"),
    }


def overview_spec(analysis_dir: str, max_time_bins: int = 800) -> dict:
    wav = os.path.join(analysis_dir, "audio.wav")
    snd = parselmouth.Sound(wav)
    dur = snd.get_total_duration()
    spec = spectrogram_bins(snd, 0.0, dur, max_time_bins)
    spec["durationSec"] = round(float(dur), 3)
    return spec


def word_patch(analysis_dir: str, index: int, pad: float = 0.09) -> dict | None:
    with open(os.path.join(analysis_dir, "analysis.json"), encoding="utf-8") as f:
        analysis = json.load(f)
    words = analysis.get("words", [])
    if index < 0 or index >= len(words):
        return None
    word = words[index]
    wav = os.path.join(analysis_dir, "audio.wav")
    snd = parselmouth.Sound(wav)
    dur = snd.get_total_duration()
    w_start, w_end = word["start"], word["end"]
    p = min(pad, max(0.03, (w_end - w_start) * 0.15))
    t0 = max(0.0, w_start - p)
    t1 = min(dur, w_end + p)
    return {
        "index": index,
        "word": word["word"],
        "t0": round(t0, 4),
        "t1": round(t1, 4),
        "spec": spectrogram_bins(snd, t0, t1, 500),
        "wav": waveform_slice(snd, t0, t1),
    }


def range_patch(analysis_dir: str, t0: float, t1: float) -> dict:
    """High-resolution spectrogram + waveform patch for an arbitrary interval.

    Used when the user zooms into the main (recording) or word window, so the
    zoomed view is re-rendered from the audio instead of stretching the
    overview bins (which would look blurry at high zoom factors).
    """
    wav = os.path.join(analysis_dir, "audio.wav")
    snd = parselmouth.Sound(wav)
    dur = snd.get_total_duration()
    t0 = max(0.0, min(dur, float(t0)))
    t1 = max(0.0, min(dur, float(t1)))
    if t1 - t0 < 0.01:  # keep at least a 10 ms window (one analysis frame)
        t1 = min(dur, t0 + 0.01)
    span = t1 - t0
    # ~one column per 2 ms of audio, capped for payload size
    max_bins = min(1000, max(160, int(span / 0.002)))
    return {
        "t0": round(t0, 4),
        "t1": round(t1, 4),
        "spec": spectrogram_bins(snd, t0, t1, max_bins),
        "wav": waveform_slice(snd, t0, t1),
    }
