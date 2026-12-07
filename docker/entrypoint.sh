#!/bin/sh
# PhonetiScope container entrypoint:
#   1. verify the pre-baked ASR + alignment models are present in the local
#      HF cache (runtime is fully offline: HF_HUB_OFFLINE=1)
#   2. make sure the SQLite database exists and matches the Prisma schema
#   3. start the Next.js standalone server from /app (cwd matters: the API
#      layer resolves data/, scripts/, db/ from process.cwd())
set -e

cd /app
mkdir -p /app/db /app/data/analyses

# Model preflight: the ASR (faster-whisper) and aligner (wav2vec2) models are
# baked into /app/.cache/huggingface at build time. With HF_HUB_OFFLINE=1 a
# missing model can never be fetched at runtime, so fail loudly here (before
# the server accepts uploads) with an actionable message.
echo "[entrypoint] checking pre-baked models (WHISPER_MODEL=${WHISPER_MODEL:-small}) ..."
if /app/.venv/bin/python - <<'EOF'
import os, sys
os.environ.setdefault("HF_HOME", "/app/.cache/huggingface")
ok = True
try:
    from huggingface_hub import snapshot_download
    from faster_whisper.utils import _MODELS
    name = os.environ.get("WHISPER_MODEL", "small")
    repo = _MODELS.get(name, name)
    snapshot_download(repo_id=repo, local_files_only=True)
    print(f"[entrypoint] whisper model OK: {name} ({repo})")
except Exception as e:
    ok = False
    print(f"[entrypoint] ERROR: whisper model '{os.environ.get('WHISPER_MODEL', 'small')}' is not in the local cache: {e}")
try:
    snapshot_download(repo_id="facebook/wav2vec2-lv-60-espeak-cv-ft", local_files_only=True)
    print("[entrypoint] aligner model OK: facebook/wav2vec2-lv-60-espeak-cv-ft")
except Exception as e:
    ok = False
    print(f"[entrypoint] ERROR: aligner model missing from local cache: {e}")
sys.exit(0 if ok else 1)
EOF
then
  :
else
  echo "[entrypoint] FATAL: models missing from the image cache." >&2
  echo "  Either rebuild with the model available (docker compose build" >&2
  echo "  --build-arg WHISPER_MODEL=<tiny|base|small|medium>) or allow network" >&2
  echo "  once by unsetting HF_HUB_OFFLINE (docker-compose.yml)." >&2
  exit 1
fi

echo "[entrypoint] applying Prisma schema to ${DATABASE_URL} ..."
node node_modules/prisma/build/index.js db push --skip-generate --accept-data-loss

echo "[entrypoint] starting PhonetiScope on ${HOSTNAME:-0.0.0.0}:${PORT:-3000} (transcription: local faster-whisper, offline) ..."
exec node .next/standalone/server.js
