"""Local speech recognition with faster-whisper (replaces the Z.ai GLM cloud ASR).

Transcribes the VAD region wavs produced by ``vad.py`` and writes one
``region_NNN.txt`` file per region — exactly the contract the downstream G2P +
CTC alignment pipeline consumes (``main.py:_load_region_transcripts``).

Transcription strategy
----------------------
1. The full 16 kHz mono ``audio.wav`` is transcribed once with word-level
   timestamps and Silero VAD pre-filtering. Whole-file context is markedly more
   accurate than per-clip transcription (whisper sees the whole utterance) and
   one pass is faster than N clips because each whisper call pads to a 30 s
   window internally.
2. Words are assigned to VAD regions by timestamp midpoint (± 0.25 s
   tolerance) and each region's text is written to ``region_NNN.txt``.
3. Any region that received no words (short clip swallowed by VAD, unlikely
   timing drift, ...) is retried individually without VAD so no region is left
   empty for avoidable reasons. An *honestly* empty transcript stays empty —
   same behaviour as the previous cloud ASR.

Language
--------
PhonetiScope targets **English (RP)** and the transcription stage defaults to
English (``WHISPER_LANGUAGE=en``), matching the espeak-ng ``en-gb`` G2P voice,
the vowel inventory and the Peterson–Barney reference data downstream. Set
``WHISPER_LANGUAGE`` (or ``--language``) to another ISO-639-1 code to
transcribe other material, or to ``auto`` to re-enable per-recording
detection; whatever is resolved is applied consistently to the whole
recording.

Configuration (environment variables, all optional)
----------------------------------------------------
  WHISPER_MODEL         model size: tiny | base | small | medium | large-v3,
                        or any CTranslate2 whisper repo id (default: small)
  WHISPER_DEVICE        cpu | auto | cuda (default: cpu)
  WHISPER_COMPUTE_TYPE  int8 | int8_float16 | float16 | float32 (default: int8)
  WHISPER_LANGUAGE      fixed language code (default: en; "auto" = detect)
  WHISPER_CPU_THREADS   CPU threads for ctranslate2 (default: min(8, cores))
  WHISPER_BEAM          beam size (default: 5)
  HF_HOME               huggingface cache dir (models are pre-baked/offline)

Writes ``asr_meta.json`` with model/language/timing data for the API layer and
benchmarks. Progress is reported through the shared ``progress.json`` contract
("transcribing" stage, 0.08 -> 0.40, exactly the range the old Node ASR used).
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import List, Optional, Tuple

try:
    import resource  # unix only; Windows desktop builds report no peak RSS
except ImportError:  # pragma: no cover
    resource = None

import soundfile as sf

# English digit normalization: whisper sometimes emits "6 spoons"; the G2P
# stage drops digit-only tokens (it keeps letters/apostrophes/hyphens), so
# digits are spelled out when the transcript is English. Other languages are
# left untouched (number-to-word rules are language-specific).
_EN_DIGITS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
    "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
    "10": "ten", "11": "eleven", "12": "twelve", "13": "thirteen",
    "14": "fourteen", "15": "fifteen", "16": "sixteen", "17": "seventeen",
    "18": "eighteen", "19": "nineteen", "20": "twenty", "30": "thirty",
    "40": "forty", "50": "fifty", "60": "sixty", "70": "seventy",
    "80": "eighty", "90": "ninety", "100": "one hundred", "1000": "one thousand",
}

_WORD_TOLERANCE = 0.25  # seconds around a region boundary for word assignment


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def whisper_config(model_override: str = "") -> dict:
    model = model_override or _env("WHISPER_MODEL", "small")
    device = _env("WHISPER_DEVICE", "cpu") or "cpu"
    compute = _env("WHISPER_COMPUTE_TYPE", "int8") or "int8"
    try:
        threads = int(_env("WHISPER_CPU_THREADS", "0"))
    except ValueError:
        threads = 0
    if threads <= 0:
        threads = min(8, os.cpu_count() or 4)
    try:
        beam = int(_env("WHISPER_BEAM", "5"))
    except ValueError:
        beam = 5
    return {
        "model": model,
        "device": device,
        "compute_type": compute,
        "cpu_threads": threads,
        "beam_size": max(1, beam),
    }


def load_model(cfg: dict):
    """Instantiate the CTranslate2 whisper model (all files come from the
    local HF cache — no network needed once pre-baked)."""
    from faster_whisper import WhisperModel
    return WhisperModel(
        cfg["model"], device=cfg["device"], compute_type=cfg["compute_type"],
        cpu_threads=cfg["cpu_threads"],
    )


def _clean_text(text: str, lang: str) -> str:
    """Whitespace cleanup + English digit spelling-out (see module docstring)."""
    text = re.sub(r"\s+", " ", text).strip()
    if lang and lang.lower().startswith("en"):
        def repl(m: re.Match) -> str:
            return _EN_DIGITS.get(m.group(0), m.group(0))
        text = re.sub(r"\d+", repl, text)
    return text


def _detect_language(model, regions: List[dict], workdir: str) -> Tuple[str, float]:
    """Detect language once for the whole recording: prefer the longest
    region (>= 2 s), else the full file. Returns (code, probability)."""
    longest = max(regions, key=lambda r: r["end"] - r["start"]) if regions else None
    audio = None
    if longest and (longest["end"] - longest["start"]) >= 2.0:
        audio, _ = sf.read(os.path.join(workdir, longest["file"]), dtype="float32")
    if audio is None:
        audio, _ = sf.read(os.path.join(workdir, "audio.wav"), dtype="float32")
    _, info = model.transcribe(audio, language=None, beam_size=1)
    return info.language, float(info.language_probability)


def _assign_words_to_regions(words: List[dict], regions: List[dict]) -> List[str]:
    """Split the global word list into per-region texts by timestamp midpoint."""
    per_region: List[List[str]] = [[] for _ in regions]
    for w in words:
        mid = (w["start"] + w["end"]) / 2.0
        for i, r in enumerate(regions):
            if r["start"] - _WORD_TOLERANCE <= mid <= r["end"] + _WORD_TOLERANCE:
                per_region[i].append(w["text"])
                break
    return [" ".join(ws).strip() for ws in per_region]


def _transcribe_full(model, audio_path: str, language: str, cfg: dict):
    audio, _ = sf.read(audio_path, dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    segments, _info = model.transcribe(
        audio,
        language=language or None,
        beam_size=cfg["beam_size"],
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 400},
        word_timestamps=True,
    )
    words: List[dict] = []
    for seg in segments:
        for w in (seg.words or []):
            token = (w.word or "").strip()
            if token:
                words.append({"text": token, "start": float(w.start), "end": float(w.end)})
    return words


def _transcribe_region(model, region_path: str, language: str, cfg: dict) -> str:
    audio, _ = sf.read(region_path, dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    segments, _info = model.transcribe(
        audio,
        language=language or None,
        beam_size=cfg["beam_size"],
        condition_on_previous_text=False,
        vad_filter=False,
    )
    return "".join(s.text for s in segments).strip()


def transcribe_workdir(workdir: str, language_override: str = "",
                       model_override: str = "", progress_fn=None) -> dict:
    """Transcribe all regions in ``workdir``. Returns the asr metadata dict.

    ``progress_fn(stage, progress, detail)`` mirrors the shared progress.json
    contract ("transcribing" spans 0.08 -> 0.40, the range the pipeline
    reserves for ASR).
    """
    def report(progress: float, detail: str = ""):
        if progress_fn:
            progress_fn("transcribing", progress, detail)

    workdir = os.path.abspath(workdir)
    with open(os.path.join(workdir, "regions.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    regions = manifest["regions"]
    audio_path = os.path.join(workdir, "audio.wav")

    report(0.08, "loading speech recognition model")
    t_start = time.time()
    cfg = whisper_config(model_override)
    model = load_model(cfg)
    load_sec = time.time() - t_start
    report(0.12, f"model {cfg['model']} ready ({cfg['device']}/{cfg['compute_type']})")

    # English (RP) is the app-level default; an explicit WHISPER_LANGUAGE=auto
    # (or --language auto) opts back into per-recording detection.
    requested = (language_override or _env("WHISPER_LANGUAGE", "en")).lower()
    if requested in {"auto", "detect", ""}:
        requested = ""
    detected: Optional[str] = None
    detect_prob: Optional[float] = None
    if requested:
        resolved = requested
    else:
        report(0.15, "detecting language")
        detected, detect_prob = _detect_language(model, regions, workdir)
        resolved = detected

    report(0.20, "recognizing speech")
    words = _transcribe_full(model, audio_path, resolved, cfg)
    texts = _assign_words_to_regions(words, regions)
    report(0.30, "writing transcripts")

    # per-region fallback for regions the full-file pass left empty
    fallback_idx: List[int] = []
    for i, r in enumerate(regions):
        if not texts[i] and (r["end"] - r["start"]) >= 0.35:
            report(0.30 + 0.08 * (i + 1) / max(len(regions), 1),
                   f"re-checking region {i + 1}/{len(regions)}")
            texts[i] = _transcribe_region(
                model, os.path.join(workdir, r["file"]), resolved, cfg)
            if texts[i]:
                fallback_idx.append(i)
    report(0.38, "transcription complete")

    per_region = []
    for i, (r, text) in enumerate(zip(regions, texts)):
        text = _clean_text(text, resolved)
        texts[i] = text
        with open(os.path.join(workdir, f"region_{r['index']:03d}.txt"), "w",
                  encoding="utf-8") as f:
            f.write(text)
        per_region.append({
            "index": r["index"], "start": r["start"], "end": r["end"],
            "audioSec": round(r["end"] - r["start"], 3),
            "words": len(text.split()) if text else 0,
            "viaFallback": i in fallback_idx,
            "text": text,
        })

    wall = time.time() - t_start
    rss_mb = (
        round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)
        if resource is not None else None
    )
    audio_sec = float(manifest.get("durationSec", 0.0))

    meta = {
        "engine": "faster-whisper",
        "model": cfg["model"],
        "device": cfg["device"],
        "computeType": cfg["compute_type"],
        "cpuThreads": cfg["cpu_threads"],
        "beamSize": cfg["beam_size"],
        "language": {
            "requested": requested,
            "detected": detected,
            "probability": round(detect_prob, 4) if detect_prob is not None else None,
            "resolved": resolved,
        },
        "loadSec": round(load_sec, 2),
        "inferSec": round(max(wall - load_sec, 0.0), 2),
        "wallSec": round(wall, 2),
        "audioSec": round(audio_sec, 2),
        "realTimeFactor": round(wall / audio_sec, 3) if audio_sec > 0 else None,
        "peakRssMb": rss_mb,
        "regions": per_region,
    }
    with open(os.path.join(workdir, "asr_meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    return meta
