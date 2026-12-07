"""English (RP-ish, espeak-ng en-gb) phone metadata.

Provides: phoneme classification (vowel / diphthong / consonant), lexical set
labels (Wells 1982), consonant manner/place/voicing, display normalization,
and Peterson & Barney (1952) reference formant values for the vowel chart.
"""

from __future__ import annotations

# ---------------------------------------------------------------------------
# Vowel inventory (espeak-ng en-gb units)
# ---------------------------------------------------------------------------

MONOPHTHONGS = {
    "iː": "FLEECE",
    "ɪ": "KIT",
    "ɛ": "DRESS",
    "æ": "TRAP",
    "ɑː": "PALM / START",
    "ɒ": "LOT",
    "ɔː": "THOUGHT / NORTH",
    "ʊ": "FOOT",
    "uː": "GOOSE",
    "ʌ": "STRUT",
    "ɜː": "NURSE",
    "ə": "commA (schwa)",
}

DIPHTHONGS = {
    "eɪ": "FACE",
    "aɪ": "PRICE",
    "ɔɪ": "CHOICE",
    "əʊ": "GOAT",
    "aʊ": "MOUTH",
    "ɪə": "NEAR",
    "eə": "SQUARE",
    "ʊə": "CURE",
}

VOWELS = {**MONOPHTHONGS, **DIPHTHONGS}

# ---------------------------------------------------------------------------
# Consonants: manner / place / voicing
# ---------------------------------------------------------------------------

CONSONANTS = {
    "p":  ("plosive", "bilabial", False),
    "b":  ("plosive", "bilabial", True),
    "t":  ("plosive", "alveolar", False),
    "d":  ("plosive", "alveolar", True),
    "k":  ("plosive", "velar", False),
    "ɡ":  ("plosive", "velar", True),
    "g":  ("plosive", "velar", True),
    "tʃ": ("affricate", "postalveolar", False),
    "dʒ": ("affricate", "postalveolar", True),
    "f":  ("fricative", "labiodental", False),
    "v":  ("fricative", "labiodental", True),
    "θ":  ("fricative", "dental", False),
    "ð":  ("fricative", "dental", True),
    "s":  ("fricative", "alveolar", False),
    "z":  ("fricative", "alveolar", True),
    "ʃ":  ("fricative", "postalveolar", False),
    "ʒ":  ("fricative", "postalveolar", True),
    "h":  ("fricative", "glottal", False),
    "m":  ("nasal", "bilabial", True),
    "n":  ("nasal", "alveolar", True),
    "ŋ":  ("nasal", "velar", True),
    "l":  ("lateral approximant", "alveolar", True),
    "ɹ":  ("approximant", "alveolar", True),
    "r":  ("approximant", "alveolar", True),
    "j":  ("approximant", "palatal", True),
    "w":  ("approximant", "labial-velar", True),
}

# ---------------------------------------------------------------------------
# Display normalization (broad British-dictionary style)
# ---------------------------------------------------------------------------

_DISPLAY_MAP = str.maketrans({
    "ɛ": "e",   # DRESS: dictionaries print /e/
    "ɹ": "r",   # broad transcription uses /r/
})


def display_ipa(unit: str) -> str:
    """Normalize one phoneme unit for display."""
    return unit.translate(_DISPLAY_MAP)


def phone_info(unit: str) -> dict:
    """Classify a phoneme unit."""
    if unit in VOWELS:
        return {
            "type": "vowel",
            "lexicalSet": VOWELS[unit],
        }
    if unit in CONSONANTS:
        manner, place, voiced = CONSONANTS[unit]
        return {
            "type": "consonant",
            "manner": manner,
            "place": place,
            "voiced": voiced,
        }
    return {"type": "other"}


# Vowel units that can be plotted on the F1/F2 vowel chart
CHARTABLE_VOWELS = set(VOWELS.keys())

# ---------------------------------------------------------------------------
# Peterson & Barney (1952) mean F1/F2 (Hz), men and women, for reference dots
# on the vowel chart. Keywords follow the original hVd words.
# ---------------------------------------------------------------------------

PB1952 = [
    # keyword, IPA-ish label, F1_m, F2_m, F1_w, F2_w
    ("heed",  "i",  270, 2290, 310, 2790),
    ("hid",   "ɪ",  390, 1990, 430, 2480),
    ("head",  "ɛ",  530, 1840, 610, 2330),
    ("had",   "æ",  660, 1720, 860, 2050),
    ("hod",   "ɑ",  730, 1090, 850, 1220),
    ("hawed", "ɔ",  570,  840, 590, 1060),
    ("hood",  "ʊ",  440, 1020, 470, 1170),
    ("who'd", "u",  300,  870, 370,  950),
    ("hud",   "ʌ",  640, 1190, 760, 1400),
    ("heard", "ɝ",  490, 1350, 560, 1650),
]

# ---------------------------------------------------------------------------
# Character variants: try these substitutions when a character is missing
# from the acoustic model's vocabulary (keys tried in order).
# ---------------------------------------------------------------------------

CHAR_VARIANTS = {
    "ɡ": ["ɡ", "g"],
    "g": ["g", "ɡ"],
    "ɹ": ["ɹ", "r"],
    "r": ["r", "ɹ"],
    "ɛ": ["ɛ", "e"],
    "e": ["e", "ɛ"],
    "ɜ": ["ɜ", "ɝ", "ə"],
    "ɑ": ["ɑ", "a", "ɐ"],
    "ɒ": ["ɒ", "ɑ", "ɔ"],
    "ɐ": ["ɐ", "ɑ", "a"],
    "ː": ["ː", "ˑ", ":"],
    "ʊ": ["ʊ", "u"],
    "ʌ": ["ʌ", "ɐ"],
    "ø": ["ø", "ɵ"],
}
