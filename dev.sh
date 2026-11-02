#!/usr/bin/env bash
# dev.sh — start the full poker stack locally.
#
# Prerequisites:
#   docker (for compose), pnpm, node >= 20
#   `pnpm install` must have been run at least once.
#
# Usage:
#   cp .env.example .env   # edit with your values
#   ./dev.sh
#
# The script starts:
#   1. Postgres + Redis (docker compose)
#   2. All schema migrations
#   3. Gateway WebSocket server (background)
#   4. API HTTP server (background)
#   5. Miniapp Vite dev server (foreground — Ctrl-C to stop everything)

set -euo pipefail
cd "$(dirname "$0")"

# ── Load .env ──────────────────────────────────────────────────────────────────
if [ -f .env ]; then
  # Export non-comment, non-empty lines
  set -o allexport
  # shellcheck disable=SC1091
  source .env
  set +o allexport
fi

# ── Validate required env vars ─────────────────────────────────────────────────
: "${DATABASE_URL:?DATABASE_URL is required — copy .env.example to .env and fill it in}"
: "${REDIS_URL:?REDIS_URL is required}"
: "${TELEGRAM_BOT_TOKEN:?TELEGRAM_BOT_TOKEN is required}"
: "${DEPOSIT_ADDRESS:?DEPOSIT_ADDRESS is required}"

# Chain services (deposit watcher + withdrawal worker) are gated on CHAIN_ENABLED=true.
# Leave unset or set to false locally when you don't have a Cosmos node.
if [ "${CHAIN_ENABLED:-}" = "true" ]; then
  : "${RPC_URL:?RPC_URL is required when CHAIN_ENABLED=true}"
  # DEPOSIT_ADDRESS already validated above.
  # WITHDRAWAL_MNEMONIC is optional — worker will refuse to start if absent.
fi

GATEWAY_WS_PORT="${GATEWAY_WS_PORT:-4000}"
GATEWAY_MGMT_PORT="${GATEWAY_MGMT_PORT:-4001}"
API_PORT="${PORT:-3000}"

# ── Infra ──────────────────────────────────────────────────────────────────────
echo "▶ Starting Postgres + Redis..."
docker compose up -d --wait postgres redis

# ── Migrations ─────────────────────────────────────────────────────────────────
echo "▶ Running migrations..."

# node-pg-migrate CLI — prefer the copy installed in any gateway devDep,
# then fall back to a global 'npx node-pg-migrate'.
NPM=$(command -v npx 2>/dev/null || true)
MIGRATE_BIN="packages/gateway/node_modules/.bin/node-pg-migrate"
if [ ! -x "$MIGRATE_BIN" ]; then
  echo "  node-pg-migrate not found at $MIGRATE_BIN, falling back to npx"
  MIGRATE_BIN="$NPM node-pg-migrate"
fi

for dir in \
  packages/ledger/migrations \
  packages/sng/migrations \
  packages/chain/migrations \
  packages/gateway/migrations \
  apps/bot/migrations
do
  echo "  → $dir"
  DATABASE_URL="$DATABASE_URL" $MIGRATE_BIN up \
    --migrations-dir "$dir" \
    --migrations-table pgmigrations
done

# ── Build TypeScript ───────────────────────────────────────────────────────────
echo "▶ Building packages..."
pnpm -r build 2>&1 | grep -v "^$" | tail -8

# ── Gateway ────────────────────────────────────────────────────────────────────
echo "▶ Starting gateway (WS :${GATEWAY_WS_PORT}, mgmt :${GATEWAY_MGMT_PORT})..."
DATABASE_URL="$DATABASE_URL" \
REDIS_URL="$REDIS_URL" \
GATEWAY_WS_PORT="$GATEWAY_WS_PORT" \
GATEWAY_MGMT_PORT="$GATEWAY_MGMT_PORT" \
LOG_LEVEL="${LOG_LEVEL:-info}" \
  node packages/gateway/dist/server.js &
GW_PID=$!

# Wait briefly for gateway management port to bind
sleep 2

# ── API ────────────────────────────────────────────────────────────────────────
echo "▶ Starting API (port ${API_PORT})..."
DATABASE_URL="$DATABASE_URL" \
REDIS_URL="$REDIS_URL" \
TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" \
DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
PORT="$API_PORT" \
GATEWAY_MGMT_URL="http://127.0.0.1:${GATEWAY_MGMT_PORT}" \
TURN_TIMEOUT_MS="${TURN_TIMEOUT_MS:-30000}" \
LOG_LEVEL="${LOG_LEVEL:-info}" \
  node packages/api/dist/server.js &
API_PID=$!

# ── Chain services (optional) ──────────────────────────────────────────────────
DEP_PID=""
WW_PID=""
if [ "${CHAIN_ENABLED:-}" = "true" ]; then
  echo "▶ Starting deposit watcher..."
  DATABASE_URL="$DATABASE_URL" \
  REDIS_URL="$REDIS_URL" \
  RPC_URL="$RPC_URL" \
  DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
    node packages/chain/dist/watcher-entry.js &
  DEP_PID=$!

  echo "▶ Starting withdrawal worker..."
  # ⚠️  Production supervisor settings:
  #   systemd: RestartSec=30, StartLimitBurst=3, StartLimitIntervalSec=300
  #   PM2:     exp_backoff_restart_delay: 30000, max_restarts: 3
  # A hot-looping withdrawal worker is worse than a stopped one.
  # Do NOT restart it in a tight loop — needs_review exits are intentional.
  DATABASE_URL="$DATABASE_URL" \
  REDIS_URL="$REDIS_URL" \
  RPC_URL="$RPC_URL" \
  DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
  WITHDRAWAL_MNEMONIC="${WITHDRAWAL_MNEMONIC:-}" \
    node packages/chain/dist/withdrawal-worker-entry.js &
  WW_PID=$!
fi

# ── Bot ────────────────────────────────────────────────────────────────────────
BOT_PID=""
if [ -n "${BOT_TOKEN:-}" ]; then
  echo "▶ Starting Telegram bot..."
  DATABASE_URL="$DATABASE_URL" \
  REDIS_URL="$REDIS_URL" \
  BOT_TOKEN="$BOT_TOKEN" \
  ANNOUNCEMENT_CHAT_ID="${ANNOUNCEMENT_CHAT_ID:-}" \
  ADMIN_TELEGRAM_ID="${ADMIN_TELEGRAM_ID:-}" \
  BOT_USERNAME="${BOT_USERNAME:-}" \
  MINIAPP_NAME="${MINIAPP_NAME:-}" \
  DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
    node --import tsx/esm apps/bot/src/index.ts &
  BOT_PID=$!
fi

echo ""
echo "  Gateway: ws://localhost:${GATEWAY_WS_PORT}  (mgmt: http://127.0.0.1:${GATEWAY_MGMT_PORT})"
echo "  API:     http://localhost:${API_PORT}"
echo "  Miniapp: http://localhost:5173  (starting below)"
if [ "${CHAIN_ENABLED:-}" = "true" ]; then
  echo "  Chain:   deposit-watcher PID=$DEP_PID  withdrawal-worker PID=$WW_PID"
fi
if [ -n "$BOT_PID" ]; then
  echo "  Bot:     PID=$BOT_PID (set BOT_TOKEN in .env to enable)"
fi
echo ""
echo "  PIDs — gateway: $GW_PID  api: $API_PID"
echo "  Press Ctrl-C to stop everything."
echo ""

cleanup() {
  echo ""
  echo "▶ Shutting down..."
  # shellcheck disable=SC2086
  kill "$GW_PID" "$API_PID" $DEP_PID $WW_PID $BOT_PID 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# ── Miniapp (foreground) ───────────────────────────────────────────────────────
cd apps/miniapp
VITE_API_URL="${VITE_API_URL:-http://localhost:${API_PORT}}" \
VITE_GATEWAY_URL="${VITE_GATEWAY_URL:-ws://localhost:${GATEWAY_WS_PORT}}" \
  pnpm dev
