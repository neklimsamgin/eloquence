"""Phonetics engine CLI.

Subcommands:
  prep        --workdir W --audio A          VAD regions + region wav slices
  transcribe  --workdir W [--language LL]    faster-whisper ASR -> region_NNN.txt
              [--model NAME]                 (local, no network, no credentials)
  finish      --workdir W --analysis-id ID   align region transcripts, measure,
                                              write analysis.json + overview figure
  figure      --analysis-dir D --type T --index I --out O
  remeasure   --analysis-dir D --maxformant HZ
  rangespec   --analysis-dir D --t0 F --t1 F --out O
  formantlist --analysis-dir D (--index I | --t0 F --t1 F) [--hz HZ] --out O

The Node.js API layer orchestrates the pipeline: prep -> transcribe -> finish.
Transcripts are written as ``region_NNN.txt`` files into the workdir by the
transcribe stage (faster-whisper, see asr_whisper.py).
Progress is reported through ``progress.json`` in the workdir.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
from datetime import datetime, timezone

import numpy as np
import soundfile as sf

import g2p
import phones
import vad

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def _write_progress(workdir: str, stage: str, progress: float, detail: str = ""):
    with open(os.path.join(workdir, "progress.json"), "w", encoding="utf-8") as f:
        json.dump({
            "stage": stage,
            "progress": round(progress, 3),
            "detail": detail,
            "ts": datetime.now(timezone.utc).isoformat(),
        }, f)


def cmd_prep(args):
    workdir = os.path.abspath(args.workdir)
    os.makedirs(workdir, exist_ok=True)
    _write_progress(workdir, "loading-audio", 0.02)

    audio = os.path.abspath(args.audio)
    x, sr = sf.read(audio, dtype="float32", always_2d=False)
    if x.ndim > 1:
        x = x.mean(axis=1)
    if sr != 16000:
        raise RuntimeError(f"expected 16 kHz audio, got {sr}")

    regions = vad.vad_regions(x, sr)
    manifest = []
    for i, r in enumerate(regions):
        a, b = int(r["start"] * sr), int(r["end"] * sr)
        slice_path = os.path.join(workdir, f"region_{i:03d}.wav")
        sf.write(slice_path, x[a:b], sr, subtype="PCM_16")
        manifest.append({"index": i, "start": round(r["start"], 4),
                         "end": round(r["end"], 4), "file": f"region_{i:03d}.wav"})
    with open(os.path.join(workdir, "regions.json"), "w", encoding="utf-8") as f:
        json.dump({"regions": manifest, "sampleRate": sr,
                   "durationSec": round(len(x) / sr, 3)}, f)

    # waveform envelope for the client canvas
    n_buckets = 2400
    bucket = max(1, len(x) // n_buckets)
    trimmed = x[: bucket * (len(x) // bucket)]
    chunks = trimmed.reshape(len(x) // bucket, bucket)
    env_max = (np.abs(chunks).max(axis=1) * 32768).round().astype(int).tolist()
    with open(os.path.join(workdir, "envelope.json"), "w", encoding="utf-8") as f:
        json.dump({"bucketMs": bucket / sr * 1000.0, "max": env_max}, f)

    _write_progress(workdir, "regions-ready", 0.08,
                    f"{len(manifest)} speech region(s)")
    print(json.dumps({"ok": True, "regions": len(manifest)}))


def cmd_transcribe(args):
    """Local ASR: faster-whisper over the VAD regions -> region_NNN.txt."""
    import asr_whisper

    workdir = os.path.abspath(args.workdir)
    meta = asr_whisper.transcribe_workdir(
        workdir,
        language_override=args.language or "",
        model_override=args.model or "",
        progress_fn=lambda stage, progress, detail: _write_progress(
            workdir, stage, progress, detail),
    )
    n_filled = sum(1 for r in meta["regions"] if r["text"])
    lang = meta["language"]["resolved"] or "auto"
    _write_progress(workdir, "transcribing", 0.40,
                    f"{n_filled} region(s) transcribed ({meta['model']}, lang {lang})")
    print(json.dumps({"ok": True, "regionsFilled": n_filled,
                      "language": lang, "model": meta["model"]}))


def _load_region_transcripts(workdir: str, manifest: list) -> list:
    """Read the transcribe-stage transcripts; missing file = empty text."""
    out = []
    for r in manifest:
        path = os.path.join(workdir, f"region_{r['index']:03d}.txt")
        text = ""
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                text = f.read().strip()
        out.append(text)
    return out


def _words_from_text(text: str) -> list:
    toks = [t for t in text.split() if t]
    words = []
    for t in toks:
        w = "".join(ch for ch in t if ch.isalpha() or ch in {"'", "-"}).strip("'-")
        if w and g2p.has_letters(w):
            words.append(w)
    return words


def _measure_and_assemble(workdir: str, analysis_id: str, all_words: list,
                          regions_info: list, max_formant: float,
                          unknown_chars: dict, duration: float, sr: int) -> dict:
    import praat_meas
    wav_path = os.path.join(workdir, "audio.wav")
    pr = praat_meas.PraatAnalyzer(wav_path, max_formant=max_formant)

    with open(os.path.join(workdir, "envelope.json"), encoding="utf-8") as f:
        envelope = json.load(f)

    for w in all_words:
        w["durMs"] = round((w["end"] - w["start"]) * 1000)
        for ph in w["phones"]:
            if ph.get("start") is not None and ph.get("end") is not None:
                ph["durMs"] = round((ph["end"] - ph["start"]) * 1000)
        w["pitch"] = pr.pitch_stats(w["start"], w["end"])
        w["intensityDb"] = pr.intensity_mean(w["start"], w["end"])
        w["tracks"] = pr.track(w["start"], w["end"], 0.01)
        for ph in w["phones"]:
            if ph.get("type") != "vowel":
                continue
            if ph.get("start") is None or ph.get("end") is None:
                continue
            dur = ph["end"] - ph["start"]
            # Steady-state measurement instead of a fixed fraction: alignment
            # boundaries often start inside the consonant transition, so the
            # detector looks for the flattest formant track region (least
            # F1/F2 movement + narrowest bandwidths), like a Praat user does.
            is_diph = ph["ipa"] in phones.DIPHTHONGS
            if is_diph:
                # diphthongs: the two glide targets. The aligner can pad either
                # side with consonant transition, so each target is searched
                # generously across its half and the steady detector finds the
                # flattest region wherever it actually is.
                measurements = {
                    "onset": pr.formants_steady(
                        ph["start"] + 0.05 * dur, ph["start"] + 0.75 * dur),
                    "mid": pr.formants_at(ph["start"] + 0.5 * dur),
                    "offset": pr.formants_steady(
                        ph["start"] + 0.30 * dur, ph["end"] - 0.05 * dur),
                }
                ph["formants"] = measurements
            else:
                # monophthongs: steadiest point of the whole vowel (mid) plus
                # the steadiest early / late regions for onset / offset
                measurements = {
                    "onset": pr.formants_steady(
                        ph["start"] + 0.05 * dur, ph["start"] + 0.45 * dur),
                    "mid": pr.formants_steady(
                        ph["start"] + 0.10 * dur, ph["end"] - 0.10 * dur),
                    "offset": pr.formants_steady(
                        ph["start"] + 0.55 * dur, ph["end"] - 0.05 * dur),
                }
                ph["formants"] = measurements
            ph["pitchHz"] = pr.pitch_median_over(
                ph["start"] + 0.25 * dur, ph["start"] + 0.75 * dur)

    vowels = [ph for w in all_words for ph in w["phones"] if ph.get("type") == "vowel"]
    speech_sec = sum(r["end"] - r["start"] for r in regions_info)
    stats = {
        "wordCount": len(all_words),
        "vowelCount": len(vowels),
        "speechSec": round(speech_sec, 2),
        "wordsPerMin": round(len(all_words) / max(speech_sec / 60.0, 1e-6), 1),
    }
    overall = pr.overall_pitch_stats()
    stats["pitchMeanHz"] = overall["mean"]
    stats["pitchMinHz"] = overall["min"]
    stats["pitchMaxHz"] = overall["max"]

    analysis = {
        "id": analysis_id,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "formantMax": max_formant,
        "durationSec": round(duration, 3),
        "sampleRate": sr,
        "transcript": " ".join(w["word"] for w in all_words),
        "waveform": envelope,
        "stats": stats,
        "regions": regions_info,
        "words": all_words,
        "warnings": [],
        "pb1952": [
            {"kw": kw, "ipa": ipa, "f1m": f1m, "f2m": f2m, "f1w": f1w, "f2w": f2w}
            for kw, ipa, f1m, f2m, f1w, f2w in phones.PB1952
        ],
    }
    if unknown_chars:
        summary = ", ".join(f"{ch}({n})" for ch, n in
                            sorted(unknown_chars.items(), key=lambda kv: -kv[1]))
        analysis["warnings"].append(
            f"Characters not in the aligner vocabulary (timing interpolated): {summary}")
    return analysis


def cmd_finish(args):
    workdir = os.path.abspath(args.workdir)
    _write_progress(workdir, "loading-aligner", 0.15, "loading phoneme model")
    import align as align_mod

    with open(os.path.join(workdir, "regions.json"), encoding="utf-8") as f:
        regions_manifest = json.load(f)
    manifest = regions_manifest["regions"]
    transcripts = _load_region_transcripts(workdir, manifest)

    aligner = align_mod.get_aligner()
    _write_progress(workdir, "aligning", 0.25, "forced phoneme alignment")

    all_words = []
    regions_info = []
    total = max(len(manifest), 1)
    for i, (r, text) in enumerate(zip(manifest, transcripts)):
        words = _words_from_text(text)
        region_audio, sr = sf.read(os.path.join(workdir, r["file"]),
                                   dtype="float32", always_2d=False)
        if words:
            g2p_result = g2p.g2p_words(words)
            region_words = aligner.align_region(region_audio, g2p_result, r["start"])
            # normalize order / dedupe zero-duration words
            region_words = [w for w in region_words if w["end"] > w["start"]]
            for wi, w in enumerate(region_words):
                w["i"] = len(all_words) + wi
            all_words.extend(region_words)
        regions_info.append({
            "start": r["start"], "end": r["end"], "text": text,
            "wordCount": len(words),
        })
        _write_progress(workdir, "aligning", 0.25 + 0.45 * (i + 1) / total,
                        f"region {i + 1}/{total}")

    if not all_words:
        raise RuntimeError("no speech could be aligned (empty transcript?)")

    _write_progress(workdir, "measuring", 0.75, "Praat measurements")
    analysis = _measure_and_assemble(
        workdir, args.analysis_id, all_words, regions_info,
        float(args.maxformant), dict(aligner.unknown_counter),
        regions_manifest["durationSec"], regions_manifest["sampleRate"],
    )

    # surface ASR provenance (engine/model/language) without changing any
    # measurement behaviour; absent for pre-existing analyses
    asr_meta_path = os.path.join(workdir, "asr_meta.json")
    if os.path.exists(asr_meta_path):
        try:
            with open(asr_meta_path, encoding="utf-8") as f:
                asr_meta = json.load(f)
            analysis["asr"] = {
                "engine": asr_meta.get("engine"),
                "model": asr_meta.get("model"),
                "language": asr_meta.get("language", {}).get("resolved"),
            }
            if asr_meta.get("language", {}).get("resolved"):
                analysis["language"] = asr_meta["language"]["resolved"]
        except (OSError, ValueError):
            pass

    # compact spectrogram for the client-side overview canvas
    import specpatch
    analysis["overviewSpec"] = specpatch.overview_spec(workdir, 800)

    with open(os.path.join(workdir, "analysis.json"), "w", encoding="utf-8") as f:
        json.dump(analysis, f, ensure_ascii=False)

    _write_progress(workdir, "figures", 0.9, "rendering overview")
    import figures
    figdir = os.path.join(workdir, "figures")
    os.makedirs(figdir, exist_ok=True)
    figures.render_overview_figure(workdir, os.path.join(figdir, "overview.png"))
    for i in range(min(8, len(analysis["words"]))):
        figures.render_word_figure(
            workdir, i, os.path.join(figdir, f"word_{i}.png"))

    _write_progress(workdir, "done", 1.0)
    print(json.dumps({"ok": True, "words": len(analysis["words"])}))


def cmd_figure(args):
    import figures
    if args.type == "word":
        ok = figures.render_word_figure(args.analysis_dir, int(args.index), args.out)
    else:
        ok = figures.render_overview_figure(args.analysis_dir, args.out)
    print(json.dumps({"ok": bool(ok)}))


def cmd_specpatch(args):
    import specpatch
    patch = specpatch.word_patch(args.analysis_dir, int(args.index))
    if patch is None:
        raise RuntimeError("word index out of range")
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(patch, f)
    print(json.dumps({"ok": True}))


def cmd_rangespec(args):
    """Spectrogram + waveform patch for an arbitrary interval (zoom views)."""
    import specpatch
    patch = specpatch.range_patch(args.analysis_dir, float(args.t0), float(args.t1))
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(patch, f)
    print(json.dumps({"ok": True}))


def cmd_formantlist(args):
    """Praat-style Formant listing (time, F1-F5, B1-B5 per analysis frame).

    Word mode (--index): listing for the word window, as shown in the word
    popup. Range mode (--t0/--t1): listing for an arbitrary highlighted
    interval on the main or word window (Praat's Listing on a selection).
    """
    import praat_meas
    d = os.path.abspath(args.analysis_dir)
    with open(os.path.join(d, "analysis.json"), encoding="utf-8") as f:
        analysis = json.load(f)
    hz = float(args.hz) if args.hz else float(analysis.get("formantMax", 5500))

    pr = praat_meas.PraatAnalyzer(os.path.join(d, "audio.wav"), max_formant=hz)

    if args.t0 is not None and args.t1 is not None:
        # ---- range mode: interval highlighted by the user ----
        t0 = max(0.0, min(pr.duration, float(args.t0)))
        t1 = max(0.0, min(pr.duration, float(args.t1)))
        if t1 < t0:
            t0, t1 = t1, t0
        if t1 - t0 < 0.01:  # at least one analysis frame (~6.25 ms)
            t1 = min(pr.duration, t0 + 0.01)
        out = {
            "index": -1,
            "word": None,
            "t0": round(t0, 4),
            "t1": round(t1, 4),
            "wordStart": None,
            "wordEnd": None,
            "formantMax": hz,
            "meta": pr.listing_meta(),
            "frames": pr.listing_frames(t0, t1),
        }
    else:
        # ---- word mode ----
        words = analysis.get("words", [])
        index = int(args.index)
        if index < 0 or index >= len(words):
            raise RuntimeError("word index out of range")
        word = words[index]
        dur = word["end"] - word["start"]
        pad = min(0.09, max(0.03, dur * 0.15))  # same window as the word patch
        t0 = max(0.0, word["start"] - pad)
        t1 = min(pr.duration, word["end"] + pad)

        out = {
            "index": index,
            "word": word["word"],
            "t0": round(t0, 4),
            "t1": round(t1, 4),
            "wordStart": round(word["start"], 4),
            "wordEnd": round(word["end"], 4),
            "formantMax": hz,
            "meta": pr.listing_meta(),
            "frames": pr.listing_frames(t0, t1),
        }

    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(json.dumps({"ok": True, "frames": len(out["frames"])}))


def cmd_remeasure(args):
    import figures
    d = os.path.abspath(args.analysis_dir)
    with open(os.path.join(d, "analysis.json"), encoding="utf-8") as f:
        analysis = json.load(f)
    # re-measure with a different formant ceiling, keeping alignment
    regions_info = analysis["regions"]
    unknown = {}
    for w in analysis["words"]:
        for ph in w["phones"]:
            if "conf" in ph and ph.get("start") is None:
                unknown[ph["ipa"]] = 1
    new = _measure_and_assemble(
        d, analysis["id"], analysis["words"], regions_info,
        float(args.maxformant), unknown, analysis["durationSec"],
        analysis["sampleRate"],
    )
    new["createdAt"] = analysis["createdAt"]
    # keep original region info incl. asr text, and the client-side spectrogram
    new["regions"] = regions_info
    if "overviewSpec" in analysis:
        new["overviewSpec"] = analysis["overviewSpec"]
    with open(os.path.join(d, "analysis.json"), "w", encoding="utf-8") as f:
        json.dump(new, f, ensure_ascii=False)
    figdir = os.path.join(d, "figures")
    os.makedirs(figdir, exist_ok=True)
    figures.render_overview_figure(d, os.path.join(figdir, "overview.png"))
    for fn in os.listdir(figdir):
        if fn.startswith("word_"):
            os.remove(os.path.join(figdir, fn))
    print(json.dumps({"ok": True}))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("prep")
    p.add_argument("--workdir", required=True)
    p.add_argument("--audio", required=True)
    p.set_defaults(func=cmd_prep)

    p = sub.add_parser("transcribe")
    p.add_argument("--workdir", required=True)
    p.add_argument("--language", default="",
                   help="ISO-639-1 code; default: WHISPER_LANGUAGE env, else English (en); "
                        "'auto' detects per recording")
    p.add_argument("--model", default="",
                   help="whisper model size; default: WHISPER_MODEL env, else small")
    p.set_defaults(func=cmd_transcribe)

    p = sub.add_parser("finish")
    p.add_argument("--workdir", required=True)
    p.add_argument("--analysis-id", required=True)
    p.add_argument("--maxformant", default="5500")
    p.set_defaults(func=cmd_finish)

    p = sub.add_parser("figure")
    p.add_argument("--analysis-dir", required=True)
    p.add_argument("--type", default="word", choices=["word", "overview"])
    p.add_argument("--index", default="0")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_figure)

    p = sub.add_parser("specpatch")
    p.add_argument("--analysis-dir", required=True)
    p.add_argument("--index", required=True)
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_specpatch)

    p = sub.add_parser("rangespec")
    p.add_argument("--analysis-dir", required=True)
    p.add_argument("--t0", required=True)
    p.add_argument("--t1", required=True)
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_rangespec)

    p = sub.add_parser("formantlist")
    p.add_argument("--analysis-dir", required=True)
    p.add_argument("--index", default="-1")
    p.add_argument("--t0", default=None)
    p.add_argument("--t1", default=None)
    p.add_argument("--hz", default="")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_formantlist)

    p = sub.add_parser("remeasure")
    p.add_argument("--analysis-dir", required=True)
    p.add_argument("--maxformant", required=True)
    p.set_defaults(func=cmd_remeasure)

    args = ap.parse_args()
    try:
        args.func(args)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        workdir = getattr(args, "workdir", None)
        if workdir:
            _write_progress(workdir, "error", 0.0, str(e))
        sys.exit(1)


if __name__ == "__main__":
    main()
