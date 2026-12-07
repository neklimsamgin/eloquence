#!/bin/bash
# Re-download all models needed by PhonetiScope into a persistent cache dir.
# Usage: bash scripts/fetch_models.sh /home/z/ps-hf-cache
set -u
CACHE="${1:-/home/z/ps-hf-cache}"
export HF_HOME="$CACHE"
mkdir -p "$CACHE"
PY=/home/z/ps-venv/bin/python

log() { echo "[$(date +%H:%M:%S)] $*"; }

fetch_whisper() {
  local model="$1"
  log "whisper $model ..."
  $PY - "$model" <<'EOF'
import sys, time
from faster_whisper import WhisperModel
m = sys.argv[1]
t = time.time()
WhisperModel(m, device="cpu", compute_type="int8")
print(f"WHISPER_{m.upper()}_READY {time.time()-t:.1f}s")
EOF
}

fetch_aligner() {
  log "wav2vec2-espeak aligner ..."
  $PY - <<'EOF'
from transformers import AutoModelForCTC, AutoTokenizer
tok = AutoTokenizer.from_pretrained("facebook/wav2vec2-lv-60-espeak-cv-ft")
model = AutoModelForCTC.from_pretrained("facebook/wav2vec2-lv-60-espeak-cv-ft")
model.eval()
print("ALIGNER_READY vocab", len(tok.get_vocab()))
EOF
}

retry() { # retry <name> <cmd...>
  local name="$1"; shift
  for i in $(seq 1 8); do
    if "$@" > /tmp/fetch_$name.log 2>&1; then grep -E "READY" /tmp/fetch_$name.log | tail -1; return 0; fi
    log "$name attempt $i failed:"; tail -2 /tmp/fetch_$name.log
    sleep 3
  done
  log "$name GAVE UP"; return 1
}

for m in tiny base small; do retry "whisper_$m" fetch_whisper "$m" || exit 1; done
retry "aligner" fetch_aligner || exit 1
log "ALL MODELS READY in $CACHE"
