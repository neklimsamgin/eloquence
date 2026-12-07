#!/usr/bin/env bash
# Bootstrap the project-local analysis venv (.venv).
#
# The platform python (/home/z/.venv) is reset on sandbox restarts, which used
# to silently break the whole analysis backend (missing torch / parselmouth ->
# every spectrogram, zoom range and formant listing request failed with 500).
# A venv inside the project directory persists together with the project, so
# the pipeline keeps working across restarts. pythonBin() in
# src/lib/analysis.ts and scripts/orchestrate.mjs prefer .venv/bin/python.
#
# Idempotent: creates the venv if missing and installs the pinned requirements.
set -eu
cd "$(dirname "$0")/.."

BASE_PY=/home/z/.venv/bin/python
[ -x "$BASE_PY" ] || BASE_PY=python3

if [ ! -x .venv/bin/python ]; then
  echo "[setup-python.sh] creating .venv with $BASE_PY ..."
  "$BASE_PY" -m venv .venv
fi

REQ="--extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt"
if [ -x /home/z/.venv/bin/pip ] && /home/z/.venv/bin/pip --python .venv/bin/python --version >/dev/null 2>&1; then
  /home/z/.venv/bin/pip --python .venv/bin/python install $REQ
else
  .venv/bin/python -m ensurepip --upgrade >/dev/null 2>&1 || true
  .venv/bin/python -m pip install $REQ
fi

.venv/bin/python - <<'EOF'
import torch, torchaudio, transformers, parselmouth, numpy, scipy, matplotlib, soundfile
print("analysis venv OK — torch", torch.__version__, "| parselmouth", parselmouth.VERSION)
EOF
echo "[setup-python.sh] done."
