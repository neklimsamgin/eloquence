"""Grapheme-to-phoneme conversion via espeak-ng (en-gb, IPA output).

espeak-ng with ``--ipa=1`` emits phoneme units separated by underscores, e.g.
``θ_ˈɔː_t``. Each underscore-separated chunk is one phoneme unit (so ``ɔː``,
``eɪ``, ``tʃ`` are single units), possibly prefixed with a stress mark
(ˈ primary, ˌ secondary). We split units, remember stress, and keep both the
raw unit (used to expand into model vocabulary characters for alignment) and
a normalized display form.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from typing import Dict, List

import phones

ESPEAK_VOICE = "en-gb"


def _resolve_espeak_bin() -> str:
    """Locate the espeak-ng CLI.

    Resolution order: ESPEAK_NG_BIN env (desktop launcher sets it), PATH
    (dev machines, Docker image), the bundled Windows runtime.
    """
    env_bin = os.environ.get("ESPEAK_NG_BIN", "").strip()
    if env_bin:
        return env_bin
    found = shutil.which("espeak-ng") or shutil.which("espeak")
    if found:
        return found
    root = os.environ.get("PHONETISCOPE_ROOT", "").strip()
    if root:
        bundled = os.path.join(root, "runtime", "espeak-ng", "espeak-ng.exe")
        if os.path.exists(bundled):
            return bundled
    return "espeak-ng"


ESPEAK_BIN = _resolve_espeak_bin()

_STRESS = {"ˈ", "ˌ"}
# characters stripped from the raw espeak output before splitting
_STRIP = set("‿\u200d\u0361\u035c-")  # ties, zero-width joiners, syllable marks


def _clean_word(word: str) -> str:
    """Keep only letters, apostrophes and hyphens (espeak handles the rest)."""
    w = "".join(ch for ch in word if ch.isalpha() or ch in {'\'', "-"})
    return w.strip("'-")


def g2p_words(words: List[str]) -> List[dict]:
    """Transcribe a batch of words.

    Returns a list aligned with ``words``: each item is a dict
    ``{"word": str, "units": [str, ...], "display": str, "stress": int}``
    where ``units`` are raw espeak phoneme units (stress marks removed),
    ``display`` is a dictionary-style IPA transcription like ``/θˈɔːt/`` and
    ``stress`` is the index of the stressed unit (-1 if none).
    """
    cleaned = [_clean_word(w) for w in words]
    # espeak-ng reads stdin line by line; one subprocess call for the batch.
    payload = "\n".join(cleaned) + "\n"
    try:
        proc = subprocess.run(
            [ESPEAK_BIN, "-v", ESPEAK_VOICE, "--ipa=1", "-q", "--stdin"],
            input=payload,
            capture_output=True,
            text=True,
            timeout=60,
        )
        lines = proc.stdout.strip().split("\n") if proc.stdout.strip() else []
    except Exception:
        lines = []

    if len(lines) != len(cleaned):
        # fall back to per-word calls for robustness
        lines = []
        for w in cleaned:
            try:
                p = subprocess.run(
                    [ESPEAK_BIN, "-v", ESPEAK_VOICE, "--ipa=1", "-q", w],
                    capture_output=True, text=True, timeout=20,
                )
                lines.append(p.stdout.strip())
            except Exception:
                lines.append("")

    results: List[dict] = []
    for word, line in zip(words, lines):
        units: List[str] = []
        stress_index = -1
        for chunk in line.split("_"):
            chunk = "".join(ch for ch in chunk if ch not in _STRIP)
            if not chunk:
                continue
            stressed = chunk[0] in _STRESS
            if stressed:
                chunk = chunk[1:]
            if not chunk:
                continue
            if stressed:
                stress_index = len(units)
            units.append(chunk)

        display_parts = []
        for i, u in enumerate(units):
            d = phones.display_ipa(u)
            if i == stress_index and "ˈ" not in d:
                d = "ˈ" + d
            display_parts.append(d)
        display = "/" + "".join(display_parts) + "/" if display_parts else ""

        results.append({
            "word": word,
            "units": units,
            "display": display,
            "stress": stress_index,
        })
    return results


def expand_unit_to_chars(unit: str) -> List[str]:
    """Split a phoneme unit into single characters for alignment.

    e.g. ``ɔː`` -> ``['ɔ', 'ː']``; ``tʃ`` -> ``['t', 'ʃ']``; ``iː`` ->
    ``['i', 'ː']``. Diphthong components are aligned separately and merged
    back afterwards.
    """
    return [ch for ch in unit if ch not in _STRESS]


def has_letters(word: str) -> bool:
    return bool(re.search(r"[^\W\d_]", word, flags=re.UNICODE))
