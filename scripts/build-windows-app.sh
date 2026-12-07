#!/usr/bin/env bash
# =============================================================================
# Build "Eloquence" — the Windows x64 portable desktop app.
#
# Produces download/Eloquence-windows-x64.zip: an Electron shell wrapping the
# local Next.js server, with bundled runtimes (node, python + torch CPU,
# ffmpeg, espeak-ng). Speech models (whisper base+small, wav2vec2 aligner,
# ~1.9 GB) are NOT baked in — the app downloads them once on first launch
# (user-selectable "compact + first-run fetch") and is fully offline after.
#
# Cross-builds on Linux. Stages and downloads live under .cache/win-build
# (gitignored). Prerequisites: node_modules installed, zip, curl, unzip.
#
#   SKIP_BUILD=1   reuse the existing .next/standalone (skip next build)
#   KEEP_STAGE=1   do not delete the staging tree after zipping
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."
PROJ="$PWD"

CACHE="$PROJ/.cache/win-build"
DEPS="$CACHE/deps"
STAGE="$CACHE/stage"
APP="$STAGE/Eloquence/resources/app"
OUT_ZIP="$PROJ/download/Eloquence-windows-x64.zip"

ELECTRON_VER="45.3.4"
NODE_VER="22.21.1"
PY_VER="3.12.10"

# python used to drive pip/verification: project venv if present, else the
# platform runtime (the project venv is often pruned for disk space)
BUILDPY="$PROJ/.venv/bin/python"
[ -x "$BUILDPY" ] || BUILDPY="/home/z/.venv/bin/python"
[ -x "$BUILDPY" ] || BUILDPY="$(command -v python3)"

mkdir -p "$DEPS" "$STAGE" "$PROJ/download"

step() { echo "[build-win] $*"; }

fetch() { # fetch <output-file> <url>
  local out="$1" url="$2"
  if [ -s "$out" ]; then step "cached: $(basename "$out")"; return 0; fi
  step "downloading $(basename "$out") ..."
  curl -fL --retry 3 --retry-delay 3 -o "$out.part" "$url"
  mv "$out.part" "$out"
}

# =============================================================================
# 1. download build dependencies
# =============================================================================
step "stage 1: downloads"
fetch "$DEPS/electron.zip" "https://github.com/electron/electron/releases/download/v${ELECTRON_VER}/electron-v${ELECTRON_VER}-win32-x64.zip"
fetch "$DEPS/node.zip" "https://nodejs.org/dist/v${NODE_VER}/node-v${NODE_VER}-win-x64.zip"
fetch "$DEPS/python-embed.zip" "https://www.python.org/ftp/python/${PY_VER}/python-${PY_VER}-embed-amd64.zip"
fetch "$DEPS/ffmpeg.zip" "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
fetch "$DEPS/espeak-ng.msi" "https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi"
fetch "$DEPS/7z.tar.xz" "https://github.com/ip7z/7zip/releases/download/24.09/7z2409-linux-x64.tar.xz"

if [ ! -x "$DEPS/7zz" ]; then
  tar -xJf "$DEPS/7z.tar.xz" -C "$DEPS" 7zz
fi

# =============================================================================
# 2. production build of the web app (standalone output)
# =============================================================================
if [ "${SKIP_BUILD:-0}" != "1" ]; then
  step "stage 2: prisma generate (native + windows engines) + next build"
  npx prisma generate
  npm run build
else
  step "stage 2: skipped (SKIP_BUILD=1)"
  [ -d .next/standalone ] || { echo ".next/standalone missing — run without SKIP_BUILD"; exit 1; }
fi

# =============================================================================
# 3. staging tree skeleton (kept intact on re-runs so the resumable pip
#    stages below only install what is missing; FORCE_CLEAN=1 rebuilds)
# =============================================================================
step "stage 3: staging tree"
if [ -f "$APP/package.json" ] && [ "${FORCE_CLEAN:-0}" != "1" ]; then
  step "existing staging tree found — resuming"
else
  rm -rf "$STAGE"
  mkdir -p "$STAGE/Eloquence/resources/app" "$APP"

# Electron runtime (the zip root IS the app folder)
unzip -q "$DEPS/electron.zip" -d "$STAGE/Eloquence"
mv "$STAGE/Eloquence/electron.exe" "$STAGE/Eloquence/Eloquence.exe"

# app package + desktop shell
cp desktop/app-package.json "$APP/package.json"
mkdir -p "$APP/desktop"
cp desktop/main.js desktop/env.js desktop/splash.html "$APP/desktop/"

# Next.js standalone server (server.js + traced node_modules + .next + public)
mkdir -p "$APP/server"
cp -r .next/standalone/. "$APP/server/"
# the trace pulls in stray project files (dev db, logs, build caches) that
# must not ship in the desktop bundle
rm -rf "$APP/server/db" "$APP/server/data" "$APP/server/.next/cache" \
       "$APP/server/dev.log" "$APP/server/server.log"
find "$APP/server" -maxdepth 1 -name "*.log" -delete 2>/dev/null || true
# the windows prisma query engine is generated next to the linux one; the
# standalone trace only guarantees the build-platform engine — copy both
rm -rf "$APP/server/node_modules/.prisma"
cp -r node_modules/.prisma "$APP/server/node_modules/.prisma"
rm -rf "$APP/server/node_modules/@prisma/client"
cp -r node_modules/@prisma/client "$APP/server/node_modules/@prisma/client"

# analysis pipeline sources (excludes local bench/dev scripts)
mkdir -p "$APP/scripts/phonetics"
cp scripts/orchestrate.mjs "$APP/scripts/"
for f in scripts/phonetics/*.py; do
  cp "$f" "$APP/scripts/phonetics/"
done
rm -rf "$APP/scripts/phonetics/__pycache__"

# public assets (demo sample + icons), fresh empty database
cp -r public "$APP/public"
mkdir -p "$APP/db"
if [ ! -f "$APP/db/custom.db" ]; then
  if [ ! -f "$CACHE/fresh.db" ]; then
    step "creating fresh application database"
    rm -f "$CACHE/fresh.db"
    DATABASE_URL="file:$CACHE/fresh.db" npx prisma db push --skip-generate --accept-data-loss >/dev/null
  fi
  cp "$CACHE/fresh.db" "$APP/db/custom.db"
fi
fi # stage 3 skeleton

# =============================================================================
# 4. bundled runtimes
# =============================================================================
step "stage 4: runtimes (node / python / ffmpeg / espeak-ng)"

# ---- node ------------------------------------------------------------------
mkdir -p "$APP/runtime/node"
rm -rf "$CACHE/node-dist"
unzip -qo "$DEPS/node.zip" -d "$CACHE/node-dist"
cp "$CACHE/node-dist/node-v${NODE_VER}-win-x64/node.exe" "$APP/runtime/node/node.exe"

# ---- ffmpeg ----------------------------------------------------------------
mkdir -p "$APP/runtime/ffmpeg"
rm -rf "$CACHE/ffmpeg-dist"
unzip -qo "$DEPS/ffmpeg.zip" -d "$CACHE/ffmpeg-dist"
cp "$CACHE/ffmpeg-dist"/ffmpeg-*-essentials_build/bin/ffmpeg.exe "$APP/runtime/ffmpeg/"
cp "$CACHE/ffmpeg-dist"/ffmpeg-*-essentials_build/bin/ffprobe.exe "$APP/runtime/ffmpeg/"

# ---- espeak-ng (from the official Windows MSI; extracted with 7zz) ---------
# The MSI payload is flat: espeak_ng.exe + libespeak_ng.dll + the files of
# espeak-ng-data. The Windows build locates espeak-ng-data/ next to the exe
# (or via ESPEAK_DATA_PATH, which the launcher also sets).
if [ ! -f "$APP/runtime/espeak-ng/espeak-ng.exe" ]; then
  step "extracting espeak-ng from the official MSI"
  rm -rf "$CACHE/espeak-extract" && mkdir -p "$CACHE/espeak-extract"
  "$DEPS/7zz" x -y -o"$CACHE/espeak-extract" "$DEPS/espeak-ng.msi" >/dev/null
  local_exe=$(find "$CACHE/espeak-extract" -maxdepth 1 -iname "espeak_ng.exe" | head -1)
  local_dll=$(find "$CACHE/espeak-extract" -maxdepth 1 -iname "libespeak_ng.dll" | head -1)
  [ -n "$local_exe" ] || { echo "espeak_ng.exe not found in the MSI"; exit 1; }
  mkdir -p "$APP/runtime/espeak-ng/espeak-ng-data"
  cp "$local_exe" "$APP/runtime/espeak-ng/espeak-ng.exe"
  [ -n "$local_dll" ] && cp "$local_dll" "$APP/runtime/espeak-ng/"
  ( cd "$CACHE/espeak-extract" \
    && find . -maxdepth 1 -mindepth 1 \
         ! -iname "espeak_ng.exe" ! -iname "libespeak_ng.dll" -print0 \
    | while IFS= read -r -d '' f; do cp -r "$f" "$APP/runtime/espeak-ng/espeak-ng-data/"; done )
fi

# ---- python: embeddable base + windows wheels ------------------------------
step "installing windows python runtime (torch cpu, faster-whisper, ...) — this takes a while"
if [ -d "$APP/runtime/python/torch" ] && [ "${FORCE_CLEAN:-0}" != "1" ]; then
  step "python runtime already installed — resuming"
else
  rm -rf "$APP/runtime/python"
  mkdir -p "$APP/runtime/python"
  unzip -q "$DEPS/python-embed.zip" -d "$APP/runtime/python"
fi

PYRT="$APP/runtime/python"
PIP_FLAGS=(install --no-cache-dir --target "$PYRT" --platform win_amd64
           --python-version 3.12 --implementation cp --abi cp312
           --only-binary=:all:)
CPU_INDEX="https://download.pytorch.org/whl/cpu"

# resumable: a marker file makes an interrupted build skip finished groups.
# torch/torchaudio install with --no-deps: their wheel metadata carries
# linux-only nvidia-* dependencies, and pip evaluates environment markers
# against the BUILD platform, which would pull unbuildable windows nvidia
# wheels. The true torch runtime deps are installed separately in 1b.
MARK="$CACHE/.pip-done"

if [ ! -f "$MARK.1" ]; then
  "$BUILDPY" -m pip "${PIP_FLAGS[@]}" --no-deps --extra-index-url "$CPU_INDEX" \
    "torch==2.15.0+cpu" "torchaudio==2.11.1+cpu" \
    || { echo "pip group 1a (torch) failed"; exit 1; }
  touch "$MARK.1"
fi
if [ ! -f "$MARK.1b" ]; then
  "$BUILDPY" -m pip "${PIP_FLAGS[@]}" \
    "filelock" "typing-extensions" "sympy" "networkx" "jinja2" "fsspec" \
    "markupsafe" "setuptools" \
    || { echo "pip group 1b (torch deps) failed"; exit 1; }
  touch "$MARK.1b"
fi
if [ ! -f "$MARK.2" ]; then
  "$BUILDPY" -m pip "${PIP_FLAGS[@]}" \
    "faster-whisper==1.2.1" "onnxruntime==1.32.0" \
    || { echo "pip group 2 failed"; exit 1; }
  touch "$MARK.2"
fi
if [ ! -f "$MARK.3" ]; then
  "$BUILDPY" -m pip "${PIP_FLAGS[@]}" \
    "transformers==5.23.0" "praat-parselmouth==0.4.7" \
    "numpy>=2.1,<2.2" "scipy>=1.14,<1.15" "matplotlib>=3.9,<3.10" \
    "soundfile>=0.13,<0.14" \
    || { echo "pip group 3 failed"; exit 1; }
  touch "$MARK.3"
fi

step "pruning python runtime (tests / headers / caches)"
rm -rf "$PYRT/torch/include" "$PYRT/torch/share" "$PYRT/torch/test" \
       "$PYRT/torch/cmake" "$PYRT/torch/bench" "$PYRT/torch/_C"/*.lib
find "$PYRT/numpy" "$PYRT/scipy" "$PYRT/matplotlib" -type d -name tests \
  -prune -exec rm -rf {} + 2>/dev/null || true
find "$PYRT" -type d -name "__pycache__" -prune -exec rm -rf {} + 2>/dev/null || true
find "$PYRT" -type f -name "*.pyc" -delete 2>/dev/null || true

# =============================================================================
# 5. docs + settings template inside the app
# =============================================================================
step "stage 5: app docs"
cat > "$STAGE/Eloquence/Readme.txt" <<'EOF'
Eloquence — phonetic analysis of English speech
================================================

Run: double-click Eloquence.exe.

Ways to install this app:
  - Eloquence-Setup-1.0.0.exe (recommended) — per-user installer with
    Start-menu/desktop shortcuts and a proper uninstaller (Settings > Apps).
  - Eloquence-windows-x64.zip — portable: unzip anywhere you can write to
    (your user directory or the Desktop); no admin rights needed.

First launch downloads the speech-analysis models (~1.9 GB, one time,
internet needed once). After that the app runs entirely on this computer:
audio never leaves it, transcription and analysis are local and free.

Data (recordings, analyses, database, models) live inside resources\app
(db/, data/, .cache/). The installer's uninstaller asks whether to keep
them; for a portable copy just delete the folder. Nothing is written
outside the app folder (or %APPDATA%\Eloquence if that folder is
read-only — a note is written to eloquence.log).

Settings (optional): create "eloquence.env" next to resources\app or
inside it — KEY=VALUE lines, e.g.

    WHISPER_MODEL=base        # faster, slightly less robust than small
    WHISPER_LANGUAGE=en       # default; "auto" re-enables detection
    ELOQUENCE_PORT=4310

Troubleshooting: the window shows a download/progress splash on first run;
server.log and eloquence.log in the data folder hold details. If Windows
Defender SmartScreen warns about an unsigned app, choose "More info" ->
"Run anyway".
EOF
cat > "$APP/eloquence.env.example" <<'EOF'
# Copy this file to "eloquence.env" (next to it or into resources\app) to
# override settings. Everything is optional.
#
# Whisper model tier: base (fast) or small (default, more robust)
# WHISPER_MODEL=small
#
# Transcription language: en (default) or "auto" to detect per recording
# WHISPER_LANGUAGE=en
#
# Local server port (rarely needs changing)
# ELOQUENCE_PORT=4310
EOF

# branding + licensing: window/taskbar icon (also used by the installer and
# its shortcuts) + third-party notices
mkdir -p "$STAGE/Eloquence/resources"
cp "$PROJ/scripts/installer/assets/icon.ico" "$STAGE/Eloquence/resources/icon.ico"
cp "$PROJ/scripts/installer/assets/THIRD-PARTY-NOTICES.txt" "$STAGE/Eloquence/"

# =============================================================================
# 6. zip
# =============================================================================
step "stage 6: zip"
rm -f "$CACHE/out.zip"
( cd "$STAGE" && zip -r -q -9 "$CACHE/out.zip" Eloquence )
mv "$CACHE/out.zip" "$OUT_ZIP"

# =============================================================================
# 7. verification
# =============================================================================
step "stage 7: verification"
"$BUILDPY" scripts/verify-windows-bundle.py "$STAGE/Eloquence" || {
  echo "BUNDLE VERIFICATION FAILED"; exit 1; }

if [ "${KEEP_STAGE:-0}" != "1" ]; then
  step "cleaning staging tree (KEEP_STAGE=1 keeps it)"
  rm -rf "$STAGE" "$CACHE/node-dist" "$CACHE/ffmpeg-dist" "$CACHE/espeak-extract"
fi

step "done: $OUT_ZIP ($(du -h "$OUT_ZIP" | cut -f1))"
