# syntax=docker/dockerfile:1
# =============================================================================
# PhonetiScope — fully self-contained, offline production image
#
# Contents:
#   - Node 22 (official binary tarball, pinned)
#   - Python 3.12 analysis venv at /app/.venv (torch-cpu, torchaudio,
#     transformers, faster-whisper, praat-parselmouth, numpy/scipy/...)
#   - ffmpeg + espeak-ng (pipeline dependencies)
#   - the wav2vec2-espeak aligner model pre-baked into /app/.cache/huggingface
#   - the faster-whisper ASR model pre-baked into the same cache
#     (WHISPER_MODEL build-arg, default "small")
#
# No ASR credentials, no paid APIs: transcription is local faster-whisper
# (CPU) and runtime model loading never touches the network (HF_HUB_OFFLINE=1).
#
# Build:  docker compose build
#         docker compose build --build-arg WHISPER_MODEL=medium   (bigger/slower, often more accurate)
# Run:    docker compose up -d
#
# The app itself runs as a Next.js standalone server started from /app so that
# process.cwd()-based paths (data/, scripts/, db/) resolve exactly like in dev.
# =============================================================================

FROM python:3.12-slim-bookworm AS base

# ---- system packages (all stages need ffmpeg/espeak-ng; runner needs node) --
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl ffmpeg espeak-ng libsndfile1 libgomp1 tar gzip \
 && rm -rf /var/lib/apt/lists/*

# ---- pinned Node.js (official binary dist, no external setup scripts) -------
ADD https://nodejs.org/dist/v22.21.1/node-v22.21.1-linux-x64.tar.gz /opt/node.tar.gz
RUN mkdir -p /opt/node \
 && tar -xzf /opt/node.tar.gz -C /opt/node --strip-components=1 \
 && rm /opt/node.tar.gz \
 && ln -s /opt/node/bin/node /usr/local/bin/node \
 && ln -s /opt/node/bin/npm  /usr/local/bin/npm \
 && ln -s /opt/node/bin/npx  /usr/local/bin/npx \
 && node --version

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

# =============================================================================
# Stage 1 — Node dependencies
# =============================================================================
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# real file copies (matches the project's dev.sh approach); reconciles even if
# package-lock.json drifts slightly from package.json
RUN npm install --no-audit --no-fund && npm cache clean --force

# =============================================================================
# Stage 2 — Python analysis venv + pre-baked aligner model
# =============================================================================
FROM base AS python-deps
WORKDIR /app
COPY requirements.txt ./
RUN python -m venv /app/.venv \
 && /app/.venv/bin/pip install --no-cache-dir \
      --extra-index-url https://download.pytorch.org/whl/cpu \
      -r requirements.txt

# Pre-bake the forced-alignment model so a fresh container never waits on the
# HF Hub at runtime. Env must match what the app uses at runtime
# (src/lib/analysis.ts defaults HF_HOME to <project>/.cache/huggingface).
ENV HF_HOME=/app/.cache/huggingface
RUN .venv/bin/python - <<'EOF'
from transformers import AutoModelForCTC, AutoTokenizer
tok = AutoTokenizer.from_pretrained("facebook/wav2vec2-lv-60-espeak-cv-ft")
model = AutoModelForCTC.from_pretrained("facebook/wav2vec2-lv-60-espeak-cv-ft")
model.eval()
print("ALIGNER MODEL BAKED, vocab", len(tok.get_vocab()))
EOF

# Pre-bake the faster-whisper ASR model (same offline guarantee). The model
# size is a build-arg so a different tier is one rebuild away; WHISPER_MODEL
# at runtime only needs to name a model that exists in this cache.
ARG WHISPER_MODEL=small
ENV WHISPER_MODEL=${WHISPER_MODEL}
RUN .venv/bin/python - <<'EOF'
import os
from faster_whisper import WhisperModel
name = os.environ.get("WHISPER_MODEL", "small")
WhisperModel(name, device="cpu", compute_type="int8")
print("WHISPER MODEL BAKED:", name)
EOF

# =============================================================================
# Stage 3 — build the Next.js standalone bundle
# =============================================================================
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# DATABASE_URL must exist at build time (Prisma client is imported by the API
# routes); it is overridden at runtime from docker-compose.yml.
ENV DATABASE_URL=file:/app/db/custom.db
RUN npm run build

# =============================================================================
# Stage 4 — runtime
# =============================================================================
FROM base AS runner
WORKDIR /app

# node binary + node_modules (prisma CLI for startup migrations, prisma client
# engines) + analysis venv + baked model cache + built app + source (the
# orchestrator and python engine run from source at runtime)
COPY --from=deps        /usr/local/bin/node       /usr/local/bin/node
COPY --from=deps        /app/node_modules         ./node_modules
COPY --from=python-deps /app/.venv                ./.venv
COPY --from=python-deps /app/.cache/huggingface   ./.cache/huggingface
COPY --from=builder     /app/.next                ./.next
COPY --from=builder     /app/public               ./public
COPY . .

# build contexts packed by a Windows client carry no POSIX exec bit; without
# this the exec-form ENTRYPOINT fails with "permission denied"
RUN chmod +x /app/docker/entrypoint.sh \
 && mkdir -p /app/db /app/data/analyses /app/upload

ARG WHISPER_MODEL=small

ENV PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATABASE_URL=file:/app/db/custom.db \
    HF_HOME=/app/.cache/huggingface \
    PHONETICS_PYTHON=/app/.venv/bin/python \
    WHISPER_MODEL=${WHISPER_MODEL} \
    WHISPER_DEVICE=cpu \
    WHISPER_COMPUTE_TYPE=int8 \
    WHISPER_LANGUAGE=en \
    HF_HUB_OFFLINE=1

EXPOSE 3000
ENTRYPOINT ["/app/docker/entrypoint.sh"]
