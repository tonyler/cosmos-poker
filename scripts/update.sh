#!/usr/bin/env bash
# update.sh — put the newest GitHub version live on this server, in one command.
#
#   bash scripts/update.sh          the newest main
#   bash scripts/update.sh <commit> a given commit (e.g. to go back to one)
#
# From your own computer:
#   ssh root@<server> 'bash /root/apps/poker/scripts/update.sh'
#
# It fetches from GitHub, lists what is new, then runs scripts/deploy.sh:
# install, build, migrate, preflight, restart under PM2, wait until healthy.
# If the new version does not come up healthy, it puts the previous commit
# back the same way. Database migrations are not undone (they only add).
set -euo pipefail

say() { echo "[update] $*"; }
die() { echo "[update] $*" >&2; exit 1; }

# Everything is in a function, so bash has read the whole file before the
# checkout replaces it.
main() {
  local root current target
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cd "$root"

  if ! git diff --quiet HEAD --; then
    git status --short --untracked-files=no >&2
    die "files above were changed on this server; commit, copy or 'git checkout -- <file>' them first"
  fi

  say "fetching from GitHub"
  git fetch -q origin main
  current="$(git rev-parse HEAD)"
  target="$(git rev-parse --verify -q "${1:-origin/main}^{commit}")" || die "no commit '${1:-}' here"

  if [ "$target" = "$current" ]; then
    say "already on $(git log -1 --format='%h %s' "$current")"
    return
  fi
  say "$(git log -1 --format='%h' "$current") → $(git log -1 --format='%h %s' "$target")"
  git log --oneline --first-parent "$current..$target" 2>/dev/null | head -20 | sed 's/^/[update]   /' || true

  # stdin from /dev/null: deploy.sh would otherwise read it as a git bundle.
  if bash scripts/deploy.sh "$target" </dev/null; then
    say "done: $(git log -1 --format='%h %s')"
    return
  fi

  say "the update failed; putting $(git log -1 --format='%h' "$current") back"
  if bash scripts/deploy.sh "$current" </dev/null; then
    die "rolled back: the site runs the previous version. See the error above."
  fi
  die "rolling back failed too: check 'pm2 logs' and run this script again"
}

main "$@"
