"""First-run model downloader for the Eloquence desktop app.

Downloads the speech models into ``$HF_HOME`` so every later run is fully
offline:

  - Systran/faster-whisper-base    (fast whisper tier, ~145 MB)
  - Systran/faster-whisper-small   (default whisper tier, ~484 MB)
  - facebook/wav2vec2-lv-60-espeak-cv-ft   (forced-alignment model, ~1.26 GB)

Runs with the bundled Windows python on first launch of the desktop app (the
Electron main process spawns it and parses its stdout), but it is plain
cross-platform python and also useful manually, e.g. to pre-warm a server:

    HF_HOME=.cache/huggingface python scripts/phonetics/fetch_models.py

Progress protocol (one JSON object per line on stdout, nothing else is ever
printed to stdout — diagnostics go to stderr):

  {"type": "plan",  "files": N, "total": bytes}
  {"type": "chunk", "delta": n, "name": "<file>"}        (bytes since last line)
  {"type": "file",  "done": bytes, "total": bytes, "name": "<repo>/<file>"}
  {"type": "retry", "name": "<file>", "message": "..."}
  {"type": "done",  "done": bytes, "total": bytes}
  {"type": "error", "message": "..."}

Downloads resume: huggingface_hub keeps partial files in ``<cache>/.incomplete``
and continues where a previous run stopped.
"""

from __future__ import annotations

import json
import os
import sys
import time

REPOS = [
    "Systran/faster-whisper-base",
    "Systran/faster-whisper-small",
    "facebook/wav2vec2-lv-60-espeak-cv-ft",
]
ATTEMPTS = 3


def emit(payload: dict) -> None:
    payload = dict(payload)
    payload.setdefault("type", "info")
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def main() -> None:
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    from huggingface_hub import HfApi, hf_hub_download
    from tqdm import tqdm

    api = HfApi()

    # ---- plan: which files, how many bytes -------------------------------
    plan: list[tuple[str, str, int]] = []
    for repo in REPOS:
        info = api.repo_info(repo, files_metadata=True)
        for s in info.siblings:
            if s.rfilename.startswith("."):
                continue
            plan.append((repo, s.rfilename, int(s.size or 0)))
    total = sum(sz for _, _, sz in plan)
    emit({"type": "plan", "files": len(plan), "total": total})

    class _ProgressTqdm(tqdm):
        """hf_hub's progress bar; forwards byte deltas to our JSON protocol."""

        def update(self, n=1):
            super().update(n)
            try:
                emit({"type": "chunk", "delta": max(0, int(n or 0)),
                      "name": str(self.desc or "")})
            except Exception:
                pass

    def download(repo: str, fn: str) -> None:
        last_err: Exception | None = None
        for attempt in range(ATTEMPTS):
            try:
                try:
                    hf_hub_download(repo_id=repo, filename=fn,
                                    tqdm_class=_ProgressTqdm)
                except TypeError:  # older huggingface_hub without tqdm_class
                    hf_hub_download(repo_id=repo, filename=fn)
                return
            except Exception as e:  # noqa: BLE001
                last_err = e
                if attempt < ATTEMPTS - 1:
                    emit({"type": "retry", "name": f"{repo}/{fn}",
                          "message": str(e)[:200]})
                    time.sleep(3 * (attempt + 1))
        raise RuntimeError(f"{repo}/{fn}: {last_err}")

    # ---- download everything, reporting exact cumulative bytes ------------
    done = 0
    for repo, fn, size in plan:
        download(repo, fn)
        done += size
        emit({"type": "file", "done": min(done, total), "total": total,
              "name": f"{repo}/{fn}"})

    emit({"type": "done", "done": total, "total": total})


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        print(f"fetch_models failed: {e}", file=sys.stderr)
        emit({"type": "error", "message": str(e)[:500]})
        sys.exit(1)
