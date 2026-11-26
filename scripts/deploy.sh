#!/usr/bin/env bash
# deploy.sh — put one commit live on this server.
#
# The Deploy GitHub Action runs this over SSH, with the commit as a git bundle
# on stdin; the deploy key can run nothing else (scripts/deploy-setup.sh).
# By hand, from a checkout that can reach the server:
#   git bundle create - HEAD | ssh <server> "deploy $(git rev-parse HEAD)"
#
# Checks out the commit, installs, builds, then scripts/prod-start.sh
# (migrate, preflight, PM2), publishes the miniapp to WEB_DIR and waits for
# the API to report healthy. Settings come from .env (ENV_FILE to override).
set -euo pipefail

# Everything is in functions, so bash has read the whole file before the
# checkout below replaces it.
die() { echo "[deploy] $*" >&2; exit 1; }
step() { echo "[deploy] $*"; }

main() {
  local root sha
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cd "$root"
  # PATH as deploy-setup.sh saw it (node from nvm or similar isn't on a
  # non-interactive SSH shell's PATH).
  # shellcheck source=/dev/null
  [ -f .deploy/env ] && . .deploy/env

  sha="${1:-${SSH_ORIGINAL_COMMAND:-}}"
  sha="${sha#deploy }"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "usage: deploy.sh <full commit sha>"

  if [ "${DEPLOY_PHASE:-1}" = 1 ]; then
    mkdir -p .deploy
    exec 9>.deploy/lock
    flock -n 9 || die "another deploy is running"
    if [ ! -t 0 ]; then
      cat > .deploy/incoming.bundle
      if [ -s .deploy/incoming.bundle ]; then
        git bundle verify -q .deploy/incoming.bundle >/dev/null 2>&1 || die "the bundle on stdin is not a git bundle"
        git fetch -q .deploy/incoming.bundle HEAD
        [ "$(git rev-parse FETCH_HEAD)" = "$sha" ] || die "the bundle holds $(git rev-parse FETCH_HEAD), not $sha"
      fi
    fi
    git cat-file -e "$sha^{commit}" 2>/dev/null || die "commit $sha is not on this server"
    step "checking out $sha"
    git -c advice.detachedHead=false checkout -q --detach "$sha"
    # Carry on with the new commit's own deploy steps (the lock stays held).
    DEPLOY_PHASE=2 exec bash "$root/scripts/deploy.sh" "$sha" </dev/null
  fi

  local env_file="${ENV_FILE:-$root/.env}"
  [ -f "$env_file" ] || die "$env_file is missing: run scripts/deploy-setup.sh"
  local todo
  todo="$(grep -o '^[A-Z_]*=<FILL_IN>' "$env_file" | cut -d= -f1 | paste -sd' ' - || true)"
  [ -z "$todo" ] || die "fill in $todo in $env_file"

  # Before loading .env: with NODE_ENV=production pnpm would skip the build tools.
  step "installing"
  pnpm install --frozen-lockfile --prefer-offline --reporter=silent
  step "building"
  pnpm -r --reporter=silent build

  ENV_FILE="$env_file" bash scripts/prod-start.sh

  # shellcheck source=scripts/env.sh
  . "$root/scripts/env.sh"
  load_env "$env_file"
  local web="${WEB_DIR:-$root/www}"
  step "publishing the miniapp to $web"
  rm -rf "$web.new" "$web.old"
  cp -a apps/miniapp/dist "$web.new"
  if [ -d "$web" ]; then mv "$web" "$web.old"; fi
  mv "$web.new" "$web"
  rm -rf "$web.old"

  step "waiting for the API"
  for _ in $(seq 1 30); do
    if curl -fsS -m 3 -o /dev/null http://127.0.0.1:3006/health; then
      local down
      down="$(pm2 jlist | node -e '
        const apps = JSON.parse(require("fs").readFileSync(0, "utf8"))
        console.log(apps.filter(a => a.name.startsWith("poker-") && a.pm2_env.status !== "online").map(a => a.name).join(" "))')"
      [ -z "$down" ] || die "not running: $down (pm2 logs <name>)"
      # What runs now, for scripts/update.sh (the folder can be ahead of it).
      echo "$sha" > .deploy/live
      step "live: $(git log -1 --format='%h %s')"
      return
    fi
    sleep 2
  done
  pm2 logs poker-api --lines 30 --nostream || true
  die "the API is not healthy after 60 s"
}

main "$@"
