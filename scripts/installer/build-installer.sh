#!/usr/bin/env bash
# =============================================================================
# Build download/Eloquence-Setup-1.0.0.exe — the per-user Windows installer.
#
# Consumes the staged bundle produced by scripts/build-windows-app.sh (run it
# with KEEP_STAGE=1 so .cache/win-build/stage/Eloquence survives).
#
#   makensis comes from apt (nsis package) or from the user-space extraction
#   ~/nsis-root (see the build notes). FORCE_CLEAN recompiles from scratch.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."
PROJ="$PWD"

CACHE="$PROJ/.cache/win-build"
PAYLOAD="$CACHE/stage/Eloquence"
OUT="$PROJ/download/Eloquence-Setup-1.0.0.exe"
NSI="$PROJ/scripts/installer/eloquence.nsi"
ICON="$PROJ/scripts/installer/assets/icon.ico"

# --- locate makensis ---------------------------------------------------------
if command -v makensis >/dev/null 2>&1; then
  MAKENSIS=makensis
elif [ -x "$HOME/nsis-root/usr/bin/makensis" ]; then
  export NSISDIR="$HOME/nsis-root/usr/share/nsis"
  MAKENSIS="$HOME/nsis-root/usr/bin/makensis"
else
  echo "makensis not found — install the 'nsis' package or extract nsis*.deb"
  exit 1
fi

# --- payload checks ----------------------------------------------------------
[ -f "$PAYLOAD/Eloquence.exe" ] || {
  echo "staged payload missing — run: scripts/build-windows-app.sh KEEP_STAGE=1"
  exit 1
}
[ -f "$PAYLOAD/resources/icon.ico" ] || { echo "icon.ico missing in payload"; exit 1; }
[ -f "$PAYLOAD/THIRD-PARTY-NOTICES.txt" ] || { echo "notices missing in payload"; exit 1; }

ESTSIZEKB=$(du -sk "$PAYLOAD" | cut -f1)
echo "[installer] payload: $(du -h "$PAYLOAD" | cut -f1), EstimatedSize=${ESTSIZEKB} KB"

# --- compile ------------------------------------------------------------------
time "$MAKENSIS" -V2 \
  -DOUTFILE="$OUT" \
  -DPAYLOAD="$PAYLOAD" \
  -DICONICO="$ICON" \
  -DESTSIZEKB="$ESTSIZEKB" \
  "$NSI"

# --- verify -------------------------------------------------------------------
python3 "$PROJ/scripts/installer/verify-installer.py" "$OUT"

# optional: list the compiled archive with 7zz if available (sanity check)
SEVENZZ="$CACHE/deps/7zz"
if [ -x "$SEVENZZ" ]; then
  PAYLOAD_FILES=$(find "$PAYLOAD" -type f | wc -l)
  LISTED=$("$SEVENZZ" l -slt "$OUT" 2>/dev/null | grep -c '^Path = ' || true)
  echo "[installer] payload files: $PAYLOAD_FILES; listed in installer: $LISTED"
fi
echo "[installer] done: $OUT ($(du -h "$OUT" | cut -f1))"
