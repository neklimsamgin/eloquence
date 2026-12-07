#!/usr/bin/env bash
# Self-healing dev launcher.
#
# Why this exists:
#  - node_modules is NOT preserved by the platform snapshot (the boot script
#    rebuilds it with `bun install`); it can also be dropped mid-session.
#    A running `next dev` then either crashes outright or keeps serving 500s
#    from memory ("Cannot find module next/...").
#  - bun install builds a hardlink farm into ~/.bun/install/cache; npm writes
#    real file copies. Both work while present, so we only reinstall when the
#    next binary is actually missing.
#
# What it does:
#  - ensures dependencies exist, starts `next dev`, restarts it whenever it
#    exits;
#  - a watchdog checks every 20 s that node_modules still exists and kills a
#    half-alive server if it does not, so the main loop can recover;
#  - stale dev servers from previous cycles (holding port 3000) are cleaned
#    up before each restart;
#  - when launched through package.json (SUPERVISED=1) the loop exits once
#    its parent pipeline is gone, so the platform's shutdown path works.
set -u
cd "$(dirname "$0")/.."

log() { echo "[dev.sh] $(date '+%H:%M:%S') $*"; }

deps_ok() {
  [ -x node_modules/.bin/next ] && [ -f node_modules/next/package.json ]
}

ensure_deps() {
  if deps_ok; then
    return 0
  fi
  log "node_modules missing — (re)installing with npm (real file copies)..."
  # a previously interrupted install can leave a half-written tree
  if [ -d node_modules ] && ! deps_ok; then
    rm -rf node_modules
  fi
  npm install --no-audit --no-fund
  deps_ok
}

NEXT_PID=0
WATCHDOG_PID=0

shutdown() {
  [ "$WATCHDOG_PID" -gt 0 ] && kill "$WATCHDOG_PID" 2>/dev/null || true
  if [ "$NEXT_PID" -gt 0 ]; then
    kill "$NEXT_PID" 2>/dev/null || true
  fi
  exit 0
}
trap shutdown TERM INT

# Kill leftover dev servers of THIS project (a next dev that lost its
# node_modules can linger half-alive and hold port 3000, which makes every
# restarted instance exit with "You can access the existing server...").
kill_stale() {
  for pid in $(pgrep -f "next dev -p 3000" 2>/dev/null; pgrep -f "next-server" 2>/dev/null); do
    [ "$pid" = "$$" ] && continue
    [ "$pid" = "$NEXT_PID" ] && continue
    kill "$pid" 2>/dev/null || true
  done
  sleep 1
}

# Watchdog: node_modules can vanish while next is running; the process then
# serves 500s from memory instead of exiting. Detect and kill it so the main
# loop reinstalls and restarts.
watchdog() {
  while true; do
    sleep 20
    if ! deps_ok; then
      log "node_modules vanished — killing the dev server to recover."
      pkill -f "next dev -p 3000" 2>/dev/null || true
      pkill -f "next-server" 2>/dev/null || true
    fi
  done
}
watchdog &
WATCHDOG_PID=$!

ensure_deps || { log "initial dependency install failed."; exit 1; }

while true; do
  # when launched from package.json (SUPERVISED=1), stop if the parent
  # pipeline is gone — the platform is shutting the dev server down
  if [ "${SUPERVISED:-0}" = "1" ] && [ "$(ps -o ppid= -p $$ 2>/dev/null | tr -d ' ')" = "1" ]; then
    log "parent process gone — exiting."
    shutdown
  fi

  ./node_modules/.bin/next dev -p 3000 &
  NEXT_PID=$!
  wait "$NEXT_PID"
  CODE=$?
  NEXT_PID=0
  log "next dev exited (code $CODE) — restoring deps and restarting in 5s..."
  sleep 5
  kill_stale
  ensure_deps || log "dependency install failed — retrying after the next cycle."
done
