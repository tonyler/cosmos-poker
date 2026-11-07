#!/usr/bin/env bash
# deploy-setup.sh — run once on the server, in this repo, to get it ready for
# the Deploy GitHub Action. Safe to run again.
#
#   bash scripts/deploy-setup.sh [public host name] [ssh port]
#
# 1. Checks node 22, pnpm, pm2, git, curl, flock, openssl, ssh-keygen.
# 2. Writes .env from env.testnet.example if there is none, and fills in any
#    empty wallet (new, funded from the faucet), admin token or database password.
# 3. Starts Postgres and Redis with docker compose, if docker is here.
# 4. Makes a deploy key that can only run scripts/deploy.sh.
# 5. Prints the three GitHub secrets to add.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
HOST_NAME="${1:-tonyler.is-not-a.dev}"
SSH_PORT="${2:-22}"

say() { echo "[setup] $*"; }
die() { echo "[setup] $*" >&2; exit 1; }

# Read and write one value in .env (values with spaces are quoted).
env_get() { node -e 'const { parseEnv } = require("node:util"); process.stdout.write(parseEnv(require("fs").readFileSync(".env", "utf8"))[process.argv[1]] ?? "")' "$1"; }
env_set() {
  local value="$2"
  [[ "$value" == *" "* ]] && value="\"$value\""
  # shellcheck disable=SC2016 # JavaScript, not shell
  KEY="$1" VALUE="$value" node -e '
    const fs = require("fs"), { KEY, VALUE } = process.env
    const lines = fs.readFileSync(".env", "utf8").split("\n")
    const i = lines.findIndex(l => l.startsWith(KEY + "="))
    if (i >= 0) lines[i] = `${KEY}=${VALUE}`; else lines.splice(lines.length - 1, 0, `${KEY}=${VALUE}`)
    fs.writeFileSync(".env", lines.join("\n"), { mode: 0o600 })'
}

# ── 1. Tools ──────────────────────────────────────────────────────────────────
missing=()
for t in node pnpm pm2 git curl flock openssl ssh-keygen; do command -v "$t" >/dev/null || missing+=("$t"); done
[ ${#missing[@]} -eq 0 ] || die "missing: ${missing[*]} (pnpm and pm2: npm install -g pnpm@9 pm2)"
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || die "node 22 or newer is needed (found $(node -v))"
mkdir -p .deploy
printf 'export PATH=%q\n' "$PATH" > .deploy/env
say "installing packages"
pnpm install --frozen-lockfile --reporter=silent

# ── 2. .env ───────────────────────────────────────────────────────────────────
if [ ! -f .env ]; then
  cp env.testnet.example .env
  say "wrote .env from env.testnet.example"
fi
chmod 600 .env

if [ -z "$(env_get ADMIN_TOKEN)" ]; then env_set ADMIN_TOKEN "$(openssl rand -hex 32)"; fi
if [ -z "$(env_get DATABASE_URL)" ]; then
  pw="$(env_get POSTGRES_PASSWORD)"
  if [ -z "$pw" ]; then pw="$(openssl rand -hex 16)"; env_set POSTGRES_PASSWORD "$pw"; fi
  env_set DATABASE_URL "postgres://postgres:$pw@127.0.0.1:5434/poker"
fi

if [ -z "$(env_get DEPOSIT_ADDRESS)" ] && [ -z "$(env_get WITHDRAWAL_MNEMONIC)" ]; then
  say "making a new hot wallet"
  wallet="$(node --input-type=module -e '
    import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing"
    const w = await DirectSecp256k1HdWallet.generate(24, { prefix: process.argv[1] })
    const [a] = await w.getAccounts()
    console.log(a.address); console.log(w.mnemonic)' "$(prefix="$(env_get BECH32_PREFIX)"; echo "${prefix:-cosmos}")")"
  address="$(sed -n 1p <<<"$wallet")"
  env_set DEPOSIT_ADDRESS "$address"
  env_set WITHDRAWAL_MNEMONIC "$(sed -n 2p <<<"$wallet")"
  say "wallet $address (its 24 words are in .env: keep a copy somewhere safe)"
  if [ "$(env_get CHAIN_ID)" = provider ]; then
    say "asking the testnet faucet for ATOM: $(curl -sS -m 30 "https://faucet.polypore.xyz/request?address=$address&chain=provider" || echo 'no answer; try again later')"
  fi
fi

# ── 3. Postgres and Redis ─────────────────────────────────────────────────────
if [[ "$(env_get DATABASE_URL)" == *"@127.0.0.1:5434/"* ]]; then
  command -v docker >/dev/null || die "DATABASE_URL points at docker compose's Postgres, but docker is not installed"
  say "starting Postgres and Redis"
  docker compose --env-file .env up -d --wait postgres redis
fi

# ── 4. Deploy key ─────────────────────────────────────────────────────────────
key="$HOME/.ssh/poker_deploy"
install -d -m 700 "$HOME/.ssh"
[ -f "$key" ] || ssh-keygen -q -t ed25519 -N "" -C poker-deploy -f "$key"
auth="$HOME/.ssh/authorized_keys"
touch "$auth" && chmod 600 "$auth"
{ grep -v ' poker-deploy$' "$auth" || true; echo "restrict,command=\"bash '$ROOT/scripts/deploy.sh'\" $(cat "$key.pub")"; } > "$auth.new"
mv "$auth.new" "$auth"

known_host="$HOST_NAME"
[ "$SSH_PORT" = 22 ] || known_host="[$HOST_NAME]:$SSH_PORT"

# ── 5. What's left ────────────────────────────────────────────────────────────
web="$(env_get WEB_DIR)"; web="${web:-$ROOT/www}"
cat <<EOF

────────────────────────────────────────────────────────────────────────────
Add three secrets in GitHub: tonyler/poker → Settings → Secrets and variables
→ Actions → New repository secret.

DEPLOY_TARGET
ssh://$(id -un)@$HOST_NAME:$SSH_PORT

DEPLOY_KNOWN_HOSTS
$(for f in /etc/ssh/ssh_host_*_key.pub; do awk -v h="$known_host" '{ print h, $1, $2 }' "$f"; done)

DEPLOY_SSH_KEY
$(cat "$key")

nginx: serve /poker/ from $web
  location /poker/api/    { proxy_pass http://127.0.0.1:3006/api/; proxy_set_header X-Forwarded-For \$remote_addr; }
  location /poker/health  { proxy_pass http://127.0.0.1:3006/health; }
  location = /poker/ws    { proxy_pass http://127.0.0.1:4006; proxy_http_version 1.1;
                            proxy_set_header Upgrade \$http_upgrade; proxy_set_header Connection upgrade;
                            proxy_read_timeout 1h; }
  location /poker/        { alias $web/; try_files \$uri \$uri/ /poker/index.html; }
EOF
todo="$(grep -o '^[A-Z_]*=<FILL_IN>' .env | cut -d= -f1 | paste -sd' ' - || true)"
[ -z "$todo" ] || echo "
Still to fill in .env: $todo"
echo "
Then every push to main deploys. Admin page: https://$HOST_NAME/poker/api/admin
────────────────────────────────────────────────────────────────────────────"
