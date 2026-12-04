#!/usr/bin/env bash
# stop.sh — stop all poker PM2 processes
set -euo pipefail
echo "[stop] Stopping poker services…"
pm2 stop '/^poker-/' 2>/dev/null || true
echo "[stop] Done."
