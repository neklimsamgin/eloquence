"""Praat-style figure rendering with matplotlib.

Word figure: three stacked panels (waveform, spectrogram with F1-F4 dot
tracks and phone boundaries, pitch contour). Overview figure: waveform plus
spectrogram of the whole recording. Spectrograms use a 50 dB dynamic range,
Gaussian window, grayscale (dark = high energy), like Praat's editor view.
"""

from __future__ import annotations

import json
import math
import os
from typing import Dict, List, Optional

import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.transforms as mtransforms
from matplotlib.ticker import MultipleLocator

import parselmouth

import phones

DPI = 110
MAX_FREQ = 5000
DYNAMIC_RANGE_DB = 50.0
WINDOW_LEN = 0.005
TIME_STEP = 0.002

FORMANT_COLORS = {1: "#dc2626", 2: "#ea580c", 3: "#16a34a", 4: "#7c3aed"}
FORMANT_LABELS = {1: "F1", 2: "F2", 3: "F3", 4: "F4"}
PITCH_COLOR = "#0d9488"


def _spectrogram_db(snd: parselmouth.Sound, t0: float, t1: float) -> tuple:
    """Gaussian-window spectrogram power in dB for [t0, t1]."""
    part = snd.extract_part(from_time=t0, to_time=t1, preserve_times=True)
    sg = part.to_spectrogram(
        window_length=WINDOW_LEN,
        maximum_frequency=MAX_FREQ,
        time_step=TIME_STEP,
    )
    try:
        power = np.array(sg.values, dtype=float)  # (freq, time)
    except Exception:
        power = np.zeros((10, 10))
    if power.size == 0:
        power = np.zeros((10, 10))
    return power, (sg.xmin, sg.xmax, sg.ymin, sg.ymax)


def _paint_spectrogram(ax, power, extent):
    db = 10.0 * np.log10(power + 1e-12)
    dbmax = db.max()
    norm = np.clip((db - (dbmax - DYNAMIC_RANGE_DB)) / DYNAMIC_RANGE_DB, 0.0, 1.0)
    img = 1.0 - norm  # dark = high energy
    ax.imshow(
        img, origin="lower", aspect="auto", extent=extent,
        cmap="gray", interpolation="bilinear", vmin=0.0, vmax=1.0,
    )
    ax.set_ylim(0, MAX_FREQ)
    ax.set_ylabel("Frequency (Hz)")


def _phone_labels(ax, phones_list, t0):
    """IPA labels per phone: x in data (time) coords, y in axes fractions,
    so the helper works on any panel regardless of its y units."""
    trans = mtransforms.blended_transform_factory(ax.transData, ax.transAxes)
    for i, ph in enumerate(phones_list):
        if ph.get("start") is None or ph.get("end") is None:
            continue
        cx = (ph["start"] + ph["end"]) / 2.0
        dur = ph["end"] - ph["start"]
        label = ph["ipa"]
        color = "#0f766e" if ph.get("type") == "vowel" else "#334155"
        weight = "bold" if ph.get("type") == "vowel" else "normal"
        if dur < 0.05:
            y, va = (0.80, "center") if i % 2 else (1.03, "bottom")
        else:
            y, va = 1.03, "bottom"
        ax.text(cx, y, label, transform=trans, ha="center", va=va, fontsize=10,
                color=color, fontweight=weight, zorder=6)


def _boundaries(ax, phones_list, t0, t1):
    for ph in phones_list:
        if ph.get("start") is None:
            continue
        ax.axvline(ph["start"], color="#94a3b8", lw=0.8, ls=(0, (4, 3)), zorder=5)
    ax.axvline(t1, color="#94a3b8", lw=0.8, ls=(0, (4, 3)), zorder=5)


def _formant_dots(ax, tracks: Dict, fmax_plausible={1: 1300, 2: 3600, 3: 4200, 4: 5200}):
    t = tracks.get("t", [])
    for n in range(1, 5):
        xs, ys = [], []
        for tt, v in zip(t, tracks.get(f"f{n}", [])):
            if v is None or v <= 0:
                continue
            if v > fmax_plausible[n] or v < 90:
                continue
            xs.append(tt)
            ys.append(v)
        if xs:
            ax.plot(xs, ys, "o", ms=2.6, color=FORMANT_COLORS[n],
                    label=FORMANT_LABELS[n], alpha=0.95, zorder=6)


def render_word_figure(analysis_dir: str, word_index: int, out_path: str) -> bool:
    with open(os.path.join(analysis_dir, "analysis.json"), encoding="utf-8") as f:
        analysis = json.load(f)
    if word_index < 0 or word_index >= len(analysis.get("words", [])):
        return False
    word = analysis["words"][word_index]
    wav = os.path.join(analysis_dir, "audio.wav")
    snd = parselmouth.Sound(wav)

    w_start, w_end = word["start"], word["end"]
    pad = min(0.12, max(0.04, (w_end - w_start) * 0.12))
    t0 = max(0.0, w_start - pad)
    t1 = min(snd.get_total_duration(), w_end + pad)

    fig, axes = plt.subplots(
        3, 1, figsize=(11.6, 8.2), dpi=DPI, sharex=True,
        gridspec_kw={"height_ratios": [1.05, 2.1, 1.0], "hspace": 0.14},
    )
    fig.suptitle(
        f"\u201c{word['word']}\u201d  {word.get('display','')}   "
        f"[{w_start:.3f} - {w_end:.3f} s, {(w_end-w_start)*1000:.0f} ms]",
        fontsize=13, fontweight="bold",
    )

    # -- waveform
    ax = axes[0]
    part = snd.extract_part(from_time=t0, to_time=t1, preserve_times=True)
    xs = np.asarray(part.xs())
    vals = np.asarray(part.values)[0]
    ax.plot(xs, vals, color="#111827", lw=0.7)
    ax.set_xlim(t0, t1)
    ax.set_ylabel("Pressure")
    ax.set_ylim(-1.05 * (np.abs(vals).max() or 0.1), 1.05 * (np.abs(vals).max() or 0.1))
    ax.grid(axis="x", color="#e2e8f0", lw=0.6)
    _boundaries(ax, word.get("phones", []), t0, t1)
    _phone_labels(ax, word.get("phones", []), t0)
    ax.tick_params(labelbottom=False)

    # -- spectrogram + formants
    ax = axes[1]
    power, extent = _spectrogram_db(snd, t0, t1)
    _paint_spectrogram(ax, power, extent)
    _boundaries(ax, word.get("phones", []), t0, t1)
    _formant_dots(ax, word.get("tracks", {}))
    _phone_labels(ax, word.get("phones", []), t0)
    ax.set_ylabel("Frequency (Hz)")
    ax.tick_params(labelbottom=False)

    # -- pitch
    ax = axes[2]
    tracks = word.get("tracks", {})
    ts = tracks.get("t", [])
    ps = tracks.get("pitch", [])
    xs = [t for t, p in zip(ts, ps) if p is not None]
    ys = [p for p in ps if p is not None]
    if xs:
        ax.plot(xs, ys, color=PITCH_COLOR, lw=2.0, label="Pitch (F0)")
        stats = word.get("pitch") or {}
        if stats.get("mean"):
            ax.axhline(stats["mean"], color=PITCH_COLOR, lw=1.0, ls=":", alpha=0.8)
            ax.text(t1, stats["mean"], f" mean {stats['mean']:.0f} Hz",
                    color=PITCH_COLOR, fontsize=9, va="bottom", ha="right")
    ax.set_xlim(t0, t1)
    ymin = 60
    ymax = max(300, (max(ys) * 1.25) if ys else 300)
    ax.set_ylim(ymin, ymax)
    ax.set_ylabel("F0 (Hz)")
    ax.set_xlabel("Time (s)")
    ax.grid(color="#e2e8f0", lw=0.6)
    ax.yaxis.set_major_locator(MultipleLocator(50))
    ax.xaxis.set_major_formatter(lambda x, pos: f"{x:.2f}")

    # legend for formant colors
    handles = [
        plt.Line2D([], [], marker="o", ls="", color=FORMANT_COLORS[n],
                   label=FORMANT_LABELS[n], ms=5)
        for n in range(1, 5)
    ]
    axes[1].legend(
        handles=handles, loc="lower left", ncols=4, framealpha=0.9,
        fontsize=9, borderpad=0.4, handletextpad=0.3, columnspacing=1.0,
    )

    fig.savefig(out_path, bbox_inches="tight", facecolor="white")
    plt.close(fig)
    return True


def render_overview_figure(analysis_dir: str, out_path: str) -> bool:
    with open(os.path.join(analysis_dir, "analysis.json"), encoding="utf-8") as f:
        analysis = json.load(f)
    wav = os.path.join(analysis_dir, "audio.wav")
    snd = parselmouth.Sound(wav)
    dur = snd.get_total_duration()

    fig, axes = plt.subplots(
        2, 1, figsize=(13.0, 4.8), dpi=DPI, sharex=True,
        gridspec_kw={"height_ratios": [1.0, 1.6], "hspace": 0.12},
    )

    ax = axes[0]
    xs = np.asarray(snd.xs())
    vals = np.asarray(snd.values)[0]
    step = max(1, int(len(xs) / 60000))
    ax.plot(xs[::step], vals[::step], color="#111827", lw=0.5)
    ax.set_xlim(0, dur)
    ax.set_ylabel("Pressure")
    ax.grid(axis="x", color="#e2e8f0", lw=0.6)
    ax.tick_params(labelbottom=False)

    ax = axes[1]
    power, extent = _spectrogram_db(snd, 0.0, dur)
    _paint_spectrogram(ax, power, extent)
    ax.set_xlabel("Time (s)")
    ax.set_ylabel("Frequency (Hz)")
    ax.xaxis.set_major_formatter(lambda x, pos: f"{x:.1f}")

    fig.savefig(out_path, bbox_inches="tight", facecolor="white")
    plt.close(fig)
    return True
