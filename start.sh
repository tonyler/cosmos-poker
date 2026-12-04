#!/usr/bin/env bash
# start.sh — build and restart poker services via PM2
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo "[start] Building packages…"
pnpm --filter miniapp --filter api --filter gateway --filter chess build

echo "[start] Publishing miniapp to www/…"
rm -rf www.new www.old
cp -a apps/miniapp/dist www.new
[ -d www ] && mv www www.old
mv www.new www
rm -rf www.old

echo "[start] Restarting PM2 services…"
pm2 restart '/^poker-/'

pm2 list
echo "[start] Done."
