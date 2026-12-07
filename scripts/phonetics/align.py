"""Forced phoneme alignment using a CTC phoneme recognition model.

Model: facebook/wav2vec2-lv-60-espeak-cv-ft (Xu et al. 2022), fine-tuned to
output espeak-ng IPA phonemes. Its vocabulary contains multi-character
tokens (``iː``, ``əʊ``, ``tʃ``, ``eə`` ...), so espeak G2P units map 1:1
onto model tokens for English.

CTC emissions are peaky: a phone is typically emitted on a single 20 ms
frame with blank absorbing the rest of its acoustic duration. Emission
frames therefore act as phone *centres*, and phone/word spans are
reconstructed with Voronoi-style midpoint splitting inside words, plus
bounded extensions (max 80 ms) across word gaps, where silence belongs to
nobody.

Frame rate: 16 kHz / conv stride 320 = 50 Hz (20 ms per frame).
"""

from __future__ import annotations

import math
import sys
from typing import Dict, List, Optional, Tuple

import numpy as np
import torch
import torchaudio
from transformers import AutoModelForCTC, AutoTokenizer

import g2p
import phones

MODEL_ID = "facebook/wav2vec2-lv-60-espeak-cv-ft"
FRAME_SEC = 0.02
CROSS_WORD_EXT = 0.08   # max seconds an edge phone extends into a word gap
EDGE_EXT = 0.08         # max seconds at region edges


class Aligner:
    def __init__(self):
        self.tokenizer = AutoTokenizer.from_pretrained(MODEL_ID)
        self.model = AutoModelForCTC.from_pretrained(MODEL_ID)
        self.model.eval()

        self.vocab: Dict[str, int] = self.tokenizer.get_vocab()
        self.blank_id = int(self.tokenizer.pad_token_id or 0)
        self.unit_cache: Dict[str, List[int]] = {}
        self.unknown_counter: Dict[str, int] = {}

    # -- vocabulary ---------------------------------------------------------

    def _unit_variants(self, unit: str) -> List[str]:
        """Whole-unit candidates: the unit itself, then char-substituted forms."""
        cands = [unit]
        # apply char variants to each character (e.g. ɡ->g) as a fallback
        chars = []
        for ch in unit:
            chars.append(phones.CHAR_VARIANTS.get(ch, [ch])[0])
        v = "".join(chars)
        if v != unit:
            cands.append(v)
        return cands

    def unit_token_ids(self, unit: str) -> List[int]:
        """Token IDs for one phoneme unit: prefer a single multi-char token,
        else expand to characters with variant fallback."""
        if unit in self.unit_cache:
            return self.unit_cache[unit]
        ids: List[int] = []
        for cand in self._unit_variants(unit):
            if cand in self.vocab:
                ids = [self.vocab[cand]]
                break
        if not ids:
            for ch in g2p.expand_unit_to_chars(unit):
                found = None
                for cand in phones.CHAR_VARIANTS.get(ch, [ch]):
                    if cand in self.vocab:
                        found = self.vocab[cand]
                        break
                if found is None:
                    self.unknown_counter[ch] = self.unknown_counter.get(ch, 0) + 1
                else:
                    ids.append(found)
        self.unit_cache[unit] = ids
        return ids

    # -- target building -----------------------------------------------------

    def build_targets(self, g2p_result: List[dict]) -> Tuple[List[int], List[dict]]:
        """Flatten word units into token IDs.

        Returns (target_ids, token_map); token_map entries carry
        ``{"wi": word_index, "ui": unit_index}`` for regrouping.
        """
        target_ids: List[int] = []
        token_map: List[dict] = []
        for wi, wres in enumerate(g2p_result):
            for ui, unit in enumerate(wres["units"]):
                for tid in self.unit_token_ids(unit):
                    target_ids.append(tid)
                    token_map.append({"wi": wi, "ui": ui})
        return target_ids, token_map

    # -- alignment -----------------------------------------------------------

    def align_region(
        self, audio: np.ndarray, g2p_result: List[dict], region_start: float
    ) -> List[dict]:
        """Align one speech region; returns word dicts with phone timings
        (absolute times)."""
        if not any(r["units"] for r in g2p_result):
            return []

        target_ids, token_map = self.build_targets(g2p_result)
        audio = audio.astype(np.float32)
        audio = (audio - audio.mean()) / np.sqrt(audio.var() + 1e-7)
        inputs = torch.from_numpy(audio).unsqueeze(0)
        with torch.no_grad():
            logits = self.model(inputs).logits  # (1, T, V)
        log_probs = torch.nn.functional.log_softmax(logits, dim=-1)[0]  # (T, V)
        T = log_probs.shape[0]

        if len(target_ids) == 0 or len(target_ids) > T:
            return self._uniform_fallback(g2p_result, region_start, len(audio) / 16000.0)

        targets = torch.tensor([target_ids], dtype=torch.int32)
        try:
            result = torchaudio.functional.forced_align(
                log_probs.unsqueeze(0), targets, blank=self.blank_id
            )
            path = result[0][0].tolist()
            path_scores = result[1][0].tolist()
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"forced_align failed ({e}); using uniform fallback", file=sys.stderr)
            return self._uniform_fallback(g2p_result, region_start, len(audio) / 16000.0)

        # ---- walk the CTC path into token spans (frames) --------------------
        L = len(target_ids)
        spans: List[List[int]] = [[] for _ in range(L)]
        ptr, t = 0, 0
        while t < T and ptr < L:
            lab = path[t]
            if lab == self.blank_id:
                t += 1
                continue
            if lab != target_ids[ptr]:
                ptr += 1
                continue
            run_start = t
            while t + 1 < T and path[t + 1] == lab:
                t += 1
            run_len = t + 1 - run_start
            m = 1
            while ptr + m < L and target_ids[ptr + m] == lab:
                m += 1
            if run_len >= m:
                for j in range(m):
                    f0 = run_start + j if j < m - 1 else run_start + m - 1
                    f1 = run_start + j if j < m - 1 else run_start + run_len - 1
                    spans[ptr + j].extend(range(f0, f1 + 1))
            else:
                for j in range(m):
                    f0 = run_start + (run_len * j) // m
                    f1 = max(f0, run_start + (run_len * (j + 1)) // m - 1)
                    spans[ptr + j].extend(range(f0, f1 + 1))
            ptr += m
            t += 1

        # ---- group token positions into units -------------------------------
        # unit_info[wi][ui] = {"frames": [...], "score": sum log-prob, "n": count}
        unit_info: List[List[dict]] = [
            [{"frames": [], "score": 0.0, "n": 0} for _ in r["units"]]
            for r in g2p_result
        ]
        for pos, frames in enumerate(spans):
            if not frames:
                continue
            tm = token_map[pos]
            info = unit_info[tm["wi"]][tm["ui"]]
            info["frames"].extend(frames)
            info["score"] += sum(path_scores[f] for f in frames)
            info["n"] += len(frames)

        # ---- reconstruct spans from emission centres ------------------------
        region_dur = len(audio) / 16000.0
        words_out: List[dict] = []
        # flattened units with centres, in order
        flat: List[dict] = []
        for wi, wres in enumerate(g2p_result):
            for ui, unit in enumerate(wres["units"]):
                info = unit_info[wi][ui]
                entry = {
                    "wi": wi, "ui": ui, "unit": unit,
                    "center": None, "edge": (None, None), "conf": 0.0,
                }
                if info["frames"]:
                    f0, f1 = min(info["frames"]), max(info["frames"])
                    entry["center"] = (f0 + f1 + 1) / 2.0 * FRAME_SEC
                    entry["edge"] = (f0 * FRAME_SEC, (f1 + 1) * FRAME_SEC)
                    entry["conf"] = math.exp(info["score"] / info["n"]) if info["n"] else 0.0
                flat.append(entry)

        # fill missing centres by interpolation between neighbours
        for k, e in enumerate(flat):
            if e["center"] is not None:
                continue
            prev_c = next((flat[j]["center"] for j in range(k - 1, -1, -1)
                           if flat[j]["center"] is not None), None)
            next_c = next((flat[j]["center"] for j in range(k + 1, len(flat))
                           if flat[j]["center"] is not None), None)
            if prev_c is not None and next_c is not None:
                e["center"] = (prev_c + next_c) / 2.0
            elif prev_c is not None:
                e["center"] = min(prev_c + 0.04, region_dur)
            elif next_c is not None:
                e["center"] = max(next_c - 0.04, 0.0)
            else:
                e["center"] = region_dur / 2.0

        # boundary between consecutive units
        def boundary(a: dict, b: dict) -> float:
            mid = (a["center"] + b["center"]) / 2.0
            if a["wi"] == b["wi"]:
                return mid
            # across words: bounded extension from each side, silence unowned
            gap = b["center"] - a["center"]
            ext = min(CROSS_WORD_EXT, gap / 2.0)
            return a["center"] + ext  # a's word ends here; b starts at its own -ext

        def word_start_bound(k: int) -> float:
            e = flat[k]
            if k == 0:
                return max(0.0, e["center"] - EDGE_EXT)
            prev, cur = flat[k - 1], flat[k]
            if prev["wi"] == cur["wi"]:
                return boundary(prev, cur)
            gap = cur["center"] - prev["center"]
            return cur["center"] - min(CROSS_WORD_EXT, gap / 2.0)

        def word_end_bound(k: int) -> float:
            e = flat[k]
            if k == len(flat) - 1:
                return min(region_dur, e["center"] + EDGE_EXT)
            cur, nxt = flat[k], flat[k + 1]
            if cur["wi"] == nxt["wi"]:
                return boundary(cur, nxt)
            gap = nxt["center"] - cur["center"]
            return cur["center"] + min(CROSS_WORD_EXT, gap / 2.0)

        # phone spans
        for k, e in enumerate(flat):
            wres = g2p_result[e["wi"]]
            if e["ui"] == 0:
                e["start"] = word_start_bound(k)
            else:
                e["start"] = boundary(flat[k - 1], e)
            if e["ui"] == len(wres["units"]) - 1:
                e["end"] = word_end_bound(k)
            else:
                e["end"] = boundary(e, flat[k + 1]) if k + 1 < len(flat) and flat[k + 1]["wi"] == e["wi"] else word_end_bound(k)
            # degenerate span: keep a minimum 40 ms around the centre
            if e["start"] >= e["end"]:
                c = e["center"]
                e["start"] = max(0.0, c - 0.02)
                e["end"] = e["start"] + 0.04
            if e["end"] > region_dur:
                e["end"] = region_dur
            if e["start"] > e["end"]:
                e["start"] = max(0.0, e["end"] - 0.02)

        # assemble words
        n_words = len(g2p_result)
        for wi in range(n_words):
            wres = g2p_result[wi]
            units = [e for e in flat if e["wi"] == wi]
            if not units:
                continue
            phone_list = []
            for e in units:
                phone_list.append({
                    "ipa": phones.display_ipa(e["unit"]),
                    "rawUnit": e["unit"],
                    "start": round(region_start + e["start"], 4),
                    "end": round(region_start + e["end"], 4),
                    "conf": round(e["conf"], 3),
                    **phones.phone_info(e["unit"]),
                })
            w_start = region_start + units[0]["start"]
            w_end = region_start + units[-1]["end"]
            mean_conf = sum(p["conf"] for p in phone_list) / len(phone_list)
            words_out.append({
                "word": wres["word"],
                "display": wres["display"],
                "stress": wres["stress"],
                "start": round(w_start, 4),
                "end": round(w_end, 4),
                "conf": round(mean_conf, 3),
                "phones": phone_list,
            })
        return words_out

    def _uniform_fallback(
        self, g2p_result: List[dict], region_start: float, region_dur: float
    ) -> List[dict]:
        words_out: List[dict] = []
        n_units_total = sum(len(r["units"]) for r in g2p_result) or 1
        unit_dur = region_dur / n_units_total
        t = region_start
        for wres in g2p_result:
            w_start = t
            phone_list = []
            for unit in wres["units"]:
                phone_list.append({
                    "ipa": phones.display_ipa(unit),
                    "rawUnit": unit,
                    "start": round(t, 4),
                    "end": round(t + unit_dur, 4),
                    "conf": 0.0,
                    **phones.phone_info(unit),
                })
                t += unit_dur
            words_out.append({
                "word": wres["word"],
                "display": wres["display"],
                "stress": wres["stress"],
                "start": round(w_start, 4),
                "end": round(t, 4),
                "conf": 0.0,
                "phones": phone_list,
            })
        return words_out


_ALIGNER: Optional[Aligner] = None


def get_aligner() -> Aligner:
    global _ALIGNER
    if _ALIGNER is None:
        _ALIGNER = Aligner()
    return _ALIGNER
