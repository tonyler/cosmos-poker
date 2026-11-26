#!/usr/bin/env bash
# prod-start.sh — migrate, check the chain and wallet, then start (or restart)
# everything under PM2. Postgres and Redis must already be running; nginx
# serves the miniapp. scripts/deploy.sh runs this after each build.
#
# Usage: bash scripts/prod-start.sh   (ENV_FILE=… to use another env file)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${ENV_FILE:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "[prod-start] $ENV_FILE not found. Run scripts/deploy-setup.sh, or copy env.production.example and fill it in." >&2
  exit 1
fi

# Load env for migrations and preflight, read the way the app reads it.
# shellcheck source=scripts/env.sh
. "$ROOT/scripts/env.sh"
load_env "$ENV_FILE"

echo "[prod-start] Running migrations…"
node --import tsx/esm "$ROOT/scripts/migrate.ts"

echo "[prod-start] Preflight…"
node --import tsx/esm "$ROOT/scripts/preflight.ts"

echo "[prod-start] Starting services via PM2…"
# A clean start: a restart would keep variables since removed from .env, and
# processes no longer configured (a withdrawal worker after its key is gone).
# Games survive it: the gateway restores tables from Redis.
pm2 delete '/^poker-/' >/dev/null 2>&1 || true
ENV_FILE="$ENV_FILE" pm2 start "$ROOT/ecosystem.config.cjs"

pm2 save
echo ""
pm2 list
echo ""
echo "[prod-start] Done."
echo "  API:     http://localhost:3006"
echo "  Gateway: ws://localhost:4006"
echo "  Miniapp: https://tonyler.is-not-a.dev/poker/"
