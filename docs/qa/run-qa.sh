#!/usr/bin/env bash
# Isolated pre-release QA runner for MEOW (/root/apps/poker).
# Uses an ephemeral local Postgres 16 instance, mocked RPC/signer, and mocked
# HTTP routes for Playwright. Never touches live DB, Redis, keys, or deploys.
set -uo pipefail

ROOT="/root/apps/poker"
WORK="$(mktemp -d /tmp/meow-qa-XXXXXX)"
PG_BIN="/usr/lib/postgresql/16/bin"
PG_PORT="${QA_PG_PORT:-15549}"
DIST_DIR="$WORK/dist"

cleanup() {
  "$PG_BIN/pg_ctl" -D "$WORK/pgdata" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

mkdir -p "$WORK/pgdata"
"$PG_BIN/initdb" -D "$WORK/pgdata" -U postgres -A trust --no-instructions >/dev/null
"$PG_BIN/pg_ctl" -D "$WORK/pgdata" -l "$WORK/pg.log" -o "-p $PG_PORT -c unix_socket_directories= -h 127.0.0.1" start >/dev/null

for _ in $(seq 1 30); do
  "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" -U postgres >/dev/null 2>&1 && break
  sleep 0.2
done

export TEST_PG_URL="postgres://postgres@127.0.0.1:$PG_PORT/postgres"

cd "$ROOT"

echo "=== 1/3: Isolated Escrow Regression Suite ==="
npx vitest run --config docs/qa/vitest.escrow.config.ts
ESCROW_RC=$?

echo "=== 2/3: Isolated UI & Client-Transfer Regression Suite ==="
(cd apps/miniapp && npx vitest run --config ../../docs/qa/vitest.ui.config.ts)
UI_RC=$?

echo "=== 3/3: Isolated Headless Chromium Smoke (Mobile, Desktop, WebGL Fallback) ==="
(cd apps/miniapp && npx vite build --outDir "$DIST_DIR" >/dev/null)
BUILD_RC=$?
BROWSER_RC=1
if [ "$BUILD_RC" -eq 0 ]; then
  QA_DIST_DIR="$DIST_DIR" node docs/qa/tests/browser-smoke.mjs
  BROWSER_RC=$?
fi

echo "=== QA SUMMARY: escrow=$ESCROW_RC ui=$UI_RC build=$BUILD_RC browser=$BROWSER_RC ==="
[ "$ESCROW_RC" -eq 0 ] && [ "$UI_RC" -eq 0 ] && [ "$BUILD_RC" -eq 0 ] && [ "$BROWSER_RC" -eq 0 ]
