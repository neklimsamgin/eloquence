#!/bin/bash
# Download the wav2vec2-espeak aligner model with retries (resumes partial blobs).
export HF_HOME=/home/z/my-project/.cache/huggingface
for i in $(seq 1 30); do
  echo "[$(date)] attempt $i" >> /tmp/model_download.log
  python3 - <<'EOF' >> /tmp/model_download.log 2>&1
from transformers import AutoModelForCTC, AutoTokenizer
tok = AutoTokenizer.from_pretrained('facebook/wav2vec2-lv-60-espeak-cv-ft')
model = AutoModelForCTC.from_pretrained('facebook/wav2vec2-lv-60-espeak-cv-ft')
model.eval()
vocab = tok.get_vocab()
print('ALIGNER MODEL READY, vocab', len(vocab))
EOF
  if grep -q "ALIGNER MODEL READY" /tmp/model_download.log; then
    echo "[$(date)] SUCCESS" >> /tmp/model_download.log
    exit 0
  fi
  sleep 5
done
echo "[$(date)] GAVE UP" >> /tmp/model_download.log
exit 1
