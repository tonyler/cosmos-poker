#!/usr/bin/env bash
# start.sh — bring up the full local stack (Postgres, Redis, migrations, API, Gateway, miniapp)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# ── Load .env ────────────────────────────────────────────────────────────────
if [ -f .env ]; then
  set -o allexport
  # shellcheck source=/dev/null
  source .env
  set +o allexport
else
  echo "[start] No .env found — copy .env.example to .env and fill in the values." >&2
  exit 1
fi

TSX="$ROOT/node_modules/.bin/tsx"
if [ ! -f "$TSX" ]; then
  echo "[start] tsx not found. Run: pnpm install" >&2
  exit 1
fi

# The API must never accept a withdrawal unless this process starts its signer
# worker too. Keep the flag derived from the actual signing configuration.
if [ -n "${WITHDRAWAL_MNEMONIC:-}" ]; then
  WITHDRAWALS_ENABLED=true
else
  WITHDRAWALS_ENABLED=false
fi

# ── Infra ────────────────────────────────────────────────────────────────────
echo "[start] Starting postgres + redis…"
docker compose up -d

echo "[start] Waiting for postgres…"
until docker compose exec -T postgres pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done

echo "[start] Waiting for redis…"
until docker compose exec -T redis redis-cli ping >/dev/null 2>&1; do sleep 1; done

# ── Migrations ───────────────────────────────────────────────────────────────
echo "[start] Running migrations…"
DATABASE_URL="$DATABASE_URL" node --import tsx/esm "$ROOT/scripts/migrate.ts"

# ── Services (background) ────────────────────────────────────────────────────
echo "[start] Starting gateway…"
(cd "$ROOT/packages/gateway" && \
  DATABASE_URL="$DATABASE_URL" \
  REDIS_URL="$REDIS_URL" \
  GATEWAY_WS_PORT="${GATEWAY_WS_PORT:-4000}" \
  GATEWAY_MGMT_PORT="${GATEWAY_MGMT_PORT:-4001}" \
  LOG_LEVEL="${LOG_LEVEL:-info}" \
  "../../node_modules/.bin/tsx" src/server.ts) &
GATEWAY_PID=$!

# Give gateway a moment to recover rooms before API starts taking traffic
sleep 1

echo "[start] Starting API…"
(cd "$ROOT/packages/api" && \
  DATABASE_URL="$DATABASE_URL" \
  REDIS_URL="$REDIS_URL" \
  TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" \
  DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
  PORT="${PORT:-3000}" \
  HOST="${HOST:-0.0.0.0}" \
  NODE_ENV="${NODE_ENV:-development}" \
  LOG_LEVEL="${LOG_LEVEL:-info}" \
  GATEWAY_MGMT_URL="${GATEWAY_MGMT_URL:-http://127.0.0.1:4001}" \
  TURN_TIMEOUT_MS="${TURN_TIMEOUT_MS:-30000}" \
  WITHDRAWALS_ENABLED="$WITHDRAWALS_ENABLED" \
  "../../node_modules/.bin/tsx" src/server.ts) &
API_PID=$!

# ── Chain services ──────────────────────────────────────────────────────────
CHAIN_PIDS=()
if [ "${CHAIN_ENABLED:-false}" = true ]; then
  if [ -z "${RPC_URL:-}" ]; then
    echo "[start] CHAIN_ENABLED=true requires RPC_URL." >&2
    exit 1
  fi
  echo "[start] Starting deposit watcher…"
  (cd "$ROOT/packages/chain" && \
    DATABASE_URL="$DATABASE_URL" \
    REDIS_URL="$REDIS_URL" \
    RPC_URL="$RPC_URL" \
    DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
    DENOM="${DENOM:-uatom}" \
    "../../node_modules/.bin/tsx" src/watcher-entry.ts) &
  CHAIN_PIDS+=("$!")

  if [ "$WITHDRAWALS_ENABLED" = true ]; then
    echo "[start] Starting withdrawal worker…"
    (cd "$ROOT/packages/chain" && \
      DATABASE_URL="$DATABASE_URL" \
      REDIS_URL="$REDIS_URL" \
      RPC_URL="$RPC_URL" \
      DEPOSIT_ADDRESS="$DEPOSIT_ADDRESS" \
      WITHDRAWAL_MNEMONIC="$WITHDRAWAL_MNEMONIC" \
      DENOM="${DENOM:-uatom}" \
      "../../node_modules/.bin/tsx" src/withdrawal-worker-entry.ts) &
    CHAIN_PIDS+=("$!")
  else
    echo "[start] Withdrawals disabled: WITHDRAWAL_MNEMONIC is not set."
  fi
else
  echo "[start] Chain watcher and withdrawals disabled: CHAIN_ENABLED is not true."
fi

echo "[start] Starting miniapp dev server…"
(cd "$ROOT/apps/miniapp" && pnpm dev) &
MINIAPP_PID=$!

echo "[start] All services running. Ctrl+C to stop."
echo "  API:     http://localhost:${PORT:-3000}"
echo "  Gateway: ws://localhost:${GATEWAY_WS_PORT:-4000}"
echo "  Miniapp: http://localhost:5173"

# ── Cleanup ───────────────────────────────────────────────────────────────────
cleanup() {
  echo ""
  echo "[start] Shutting down…"
  kill "$GATEWAY_PID" "$API_PID" "$MINIAPP_PID" "${CHAIN_PIDS[@]}" 2>/dev/null || true
  wait "$GATEWAY_PID" "$API_PID" "$MINIAPP_PID" "${CHAIN_PIDS[@]}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

wait
