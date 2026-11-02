#!/usr/bin/env bash
# prod-start.sh — start API + Gateway via PM2 (postgres/redis must already be running).
# Miniapp is served as static files by nginx — no Vite dev server needed.
#
# Usage: bash scripts/prod-start.sh [--env-file .env]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${ENV_FILE:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "[prod-start] $ENV_FILE not found. Copy env.testnet.example and fill in the values." >&2
  exit 1
fi

# Load env for the migration step
set -o allexport
# shellcheck source=/dev/null
source "$ENV_FILE"
set +o allexport

echo "[prod-start] Running migrations…"
node --import tsx/esm "$ROOT/scripts/migrate.ts"

echo "[prod-start] Starting services via PM2…"
# Pass the exact file through to the ecosystem, too.  --update-env updates an
# existing PM2 process rather than leaving it on a stale DATABASE_URL.
ENV_FILE="$ENV_FILE" pm2 start "$ROOT/ecosystem.config.cjs" --update-env

pm2 save
echo ""
pm2 list
echo ""
echo "[prod-start] Done."
echo "  API:     http://localhost:${PORT:-3006}"
echo "  Gateway: ws://localhost:${GATEWAY_WS_PORT:-4006}"
echo "  Miniapp: https://tonyler.is-not-a.dev/poker/"
