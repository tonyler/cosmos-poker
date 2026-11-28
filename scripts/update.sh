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
  local root live target
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cd "$root"

  if ! git diff --quiet HEAD --; then
    git status --short --untracked-files=no >&2
    die "files above were changed on this server; commit, copy or 'git checkout -- <file>' them first"
  fi

  say "fetching from GitHub"
  git fetch -q origin main
  target="$(git rev-parse --verify -q "${1:-origin/main}^{commit}")" || die "no commit '${1:-}' here"
  # What is running, which a 'git pull' can leave behind the folder. Unknown
  # (never deployed by deploy.sh): deploy, and roll back to the folder's commit.
  live="$(cat .deploy/live 2>/dev/null || true)"
  if [ "$target" = "$live" ]; then
    say "already live: $(git log -1 --format='%h %s' "$live")"
    return
  fi
  local previous="${live:-$(git rev-parse HEAD)}"
  if [ -n "$live" ]; then
    say "$(git log -1 --format='%h' "$live") → $(git log -1 --format='%h %s' "$target")"
    git log --oneline --first-parent "$live..$target" 2>/dev/null | head -20 | sed 's/^/[update]   /' || true
  else
    say "putting $(git log -1 --format='%h %s' "$target") live"
  fi

  # stdin from /dev/null: deploy.sh would otherwise read it as a git bundle.
  if bash scripts/deploy.sh "$target" </dev/null; then
    git checkout -q main 2>/dev/null || true
    say "done: $(git log -1 --format='%h %s')"
    return
  fi

  if [ "$previous" = "$target" ]; then
    git checkout -q main 2>/dev/null || true
    die "the update failed. Nothing was put live before, so there is nothing to go back to: the processes that were running keep running. See the error above."
  fi
  say "the update failed; putting $(git log -1 --format='%h' "$previous") back"
  if bash scripts/deploy.sh "$previous" </dev/null; then
    git checkout -q main 2>/dev/null || true
    die "rolled back: the site runs the previous version. See the error above."
  fi
  git checkout -q main 2>/dev/null || true
  die "rolling back failed too: check 'pm2 logs' and run this script again"
}

main "$@"
