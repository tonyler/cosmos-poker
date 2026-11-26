# Poker Platform

Provably-fair heads-up SNG platform for Telegram Mini App. No live chain required for local development.

## Quick Start

```bash
# 1. Install dependencies
pnpm install

# 2. Configure environment
cp env.example .env
# Edit .env — set TELEGRAM_BOT_TOKEN and DEPOSIT_ADDRESS at minimum

# 3. Start everything (Postgres, Redis, migrations, API, Gateway, miniapp)
pnpm start
```

### What `pnpm start` does

1. `docker compose up -d` — starts Postgres 16 and Redis 7
2. Waits for both to be healthy
3. Runs all schema migrations (ledger → sng → chain → gateway)
4. Starts the **gateway** (`packages/gateway`) on ports 4000 (WS) and 4001 (mgmt HTTP)
5. Starts the **API** (`packages/api`) on port 3000
6. Starts the **miniapp** Vite dev server (`apps/miniapp`) on port 5173

All three services run in the same terminal; Ctrl-C stops all of them and leaves the Docker containers running.

### Without Docker or Telegram

`sandbox/sb up` runs the whole stack natively and lets you open the miniapp as
fake users. See `sandbox/README.md`.

## Required Environment Variables

| Variable | Where used | Required | Notes |
|---|---|---|---|
| `DATABASE_URL` | API, Gateway | yes | Postgres connection string |
| `REDIS_URL` | API, Gateway | yes | Redis connection string |
| `TELEGRAM_BOT_TOKEN` | API | yes | From @BotFather — used to verify Telegram Mini App `initData` |
| `DEPOSIT_ADDRESS` | API | yes | Cosmos address shown to users for on-chain deposits |
| `PORT` | API | no | Default 3000 |
| `HOST` | API | no | Default 0.0.0.0 |
| `NODE_ENV` | API | no | development / test / production |
| `LOG_LEVEL` | API, Gateway | no | trace / debug / info / warn / error / silent. Default info |
| `GATEWAY_MGMT_URL` | API | no | Default `http://127.0.0.1:4001` |
| `TURN_TIMEOUT_MS` | API | no | Player action timeout in ms. Default 30 000 |
| `GATEWAY_WS_PORT` | Gateway | no | Default 4000 |
| `GATEWAY_MGMT_PORT` | Gateway | no | Default 4001 |

See `env.example` for a copy-pasteable template.

If a service starts and immediately crashes with a "missing environment variable" error, that is the bug — every required variable must be documented and present. `env.example` is the authoritative list.

## Running Migrations Only

```bash
DATABASE_URL=postgres://... pnpm migrate
```

The schema is `migrations/001_schema.sql`. A change is a new numbered file
next to it. A fresh database gets the house account and a default template
(chips and blinds every game copies), so tables and tournaments work at once.

## End-to-End Tests (no live chain)

The e2e suite runs everything in-process against throwaway Postgres + Redis (testcontainers, or your own servers via `TEST_PG_URL` / `TEST_REDIS_URL`; `sandbox/sb test --all` sets them).

```bash
pnpm e2e
```

Tests cover:
- Part 2: Full 2-player SNG lifecycle (9 steps: template → register → running → play → payouts → hand history)
- Part 3: No hole-card leak to peers; `recordResults` idempotency; gateway crash recovery (with and without hand history)

## Architecture

```
pnpm start
├── docker compose (Postgres + Redis)
├── packages/gateway/src/server.ts   — WebSocket server (port 4000)
│   └── management HTTP API           (port 4001, localhost only)
├── packages/api/src/server.ts       — REST API (port 3000)
│   └── calls gateway /rooms when SNG fills
└── apps/miniapp                     — Telegram Mini App (Vite, port 5173)
```

### SNG lifecycle (what wires what)

1. Client POSTs `/api/sngs/:id/register`
2. When the last seat fills, the API calls `launchRoom()` synchronously in the registration handler
3. `launchRoom()` calls `assignSeats()`, writes a `room_registry` row (crash-recovery anchor), then calls `onSngStarted`
4. `onSngStarted` POSTs to `GATEWAY_MGMT_URL/rooms` (separate process) or calls `gateway.createRoom()` directly (in-process/e2e)
5. Gateway creates an in-memory `Room`, starts the tick timer, and waits for players to connect
6. Players connect via WebSocket, authenticate with their session token, and receive `'ready'` with the tableId
7. When the table finishes, the gateway persists `hand_histories`, calls `sngService.recordResults()`, and broadcasts `'finished'`

### Crash recovery

If the gateway process dies mid-game, `recoverRooms()` runs on the next startup:

- **Hand history exists** → extract placements, call `recordResults` (idempotent), mark room finished
- **Usable Redis snapshot** → restore the room and resume play
- **No history or usable snapshot** → mark room `needs_review`; the SNG remains running until an operator resolves it

## Update the server

One command puts the newest `main` live, from the app's folder on the server:

```bash
bash scripts/update.sh            # the newest main on GitHub
bash scripts/update.sh <commit>   # a given commit, e.g. to go back
ssh root@<server> 'bash /root/apps/poker/scripts/update.sh'   # from your computer
```

It fetches from GitHub, lists what is new, and runs `scripts/deploy.sh`
(install, build, migrate, preflight, restart under PM2, wait for `/health`).
If the new version does not come up healthy, it puts the previous commit back.
It stops without changing anything if files in the folder were edited on the
server.

## Deploy (testnet)

Every commit on `main` that passes Verify is deployed to the server by
`.github/workflows/deploy.yml`. The Action sends the commit over SSH as a git
bundle, so the server needs no GitHub access, and its key can only run
`scripts/deploy.sh`: check out, install, build, migrate, preflight, restart
under PM2, publish the miniapp, wait for `/health`.

Once, on the server, in a clone of this repo:

```bash
bash scripts/deploy-setup.sh
```

It writes `.env` from `env.testnet.example` with a new hot wallet (funded from
the testnet faucet), an admin token and a database password, starts Postgres
and Redis with docker compose, makes the deploy key, and prints the three
GitHub secrets (`DEPLOY_TARGET`, `DEPLOY_KNOWN_HOSTS`, `DEPLOY_SSH_KEY`) and
the nginx locations. To deploy without a push, run the Deploy workflow from
the Actions tab.

On testnet players open `https://tonyler.is-not-a.dev/poker/` in a browser
and connect Keplr; with no `TELEGRAM_BOT_TOKEN` there is no Telegram sign-in.

The testnet is the Cosmos Hub public testnet (chain id `provider`).
Faucet: `https://faucet.polypore.xyz/request?address=<ADDRESS>&chain=provider`.

---

### Two ways in: Telegram and the web app (Keplr)

The same app, the same tables. In **Telegram** a player signs in with their
Telegram account, deposits to the platform's address with their memo, plays
from that balance, and withdraws to any address. On the **web** (the same URL
in a browser) there is no Telegram: the player taps Connect Keplr and signs a
one-time message (no transaction, no fee); the wallet is the account. They
deposit from Keplr in the app, play from that balance, and withdrawals only go
back to that wallet. A deposit from a player's own wallet is theirs even
without the memo. `CHAIN_ID` and `RPC_URL` tell the web app which chain to use.

### Alerts and the admin page

Anything a person has to look at (a game that couldn't settle, a withdrawal in
an unknown state, a deposit no account can be credited for, the books drifting
from the chain) raises an alert, and so does a money service that stops: the deposit watcher
not polling for 3 minutes, withdrawals not moving, or the solvency check not
reporting. A deposit arriving in a form the watcher can't
read (IBC, authz) is kept as unmatched: `pnpm admin unmatched`. Every
alert is stored, logged as an error, and posted to `ALERT_WEBHOOK_URL` if set
(any URL that takes JSON; Slack and Discord read its `text` / `content`).

Set `ADMIN_TOKEN` (`openssl rand -hex 32`) to open the admin page at
`/poker/api/admin`. It shows the books, paused games and open alerts, and
resolves a paused game in one of three ways:

- **Settle**: the table finished and its hand history has the result; record it.
- **Restart**: nobody at the table is out yet; deal it again with the same players.
- **Refund**: cancel the game and give every entrant their buy-in back.

A tournament with a paused table is paused too; settling or restarting the
table lets it carry on. The same actions are in `pnpm admin` (`list`,
`resolve-game <id> --settle|--restart|--refund`, `alerts`). Every action is
written to `admin_actions`.

### Community group (SNG announcements)

The community group invite link is `https://t.me/+OSDP7QZHCJVkOGNk`. Its numeric chat id is needed for SNG announcements:

1. Add the bot as an admin of the group
2. Post any message in the group
3. Call `GET https://api.telegram.org/bot<TOKEN>/getUpdates` — find the entry where `message.chat.type == "supergroup"` and read `chat.id` (also negative)
4. Set `ANNOUNCEMENT_CHAT_ID=<that id>` in `.env`

---


## Known Gaps (pre-production)

- **Chain services are opt-in locally**: `scripts/start.sh` starts the deposit watcher (and the withdrawal worker when `WITHDRAWAL_MNEMONIC` is set) only with `CHAIN_ENABLED=true` and `RPC_URL`; PM2 (`ecosystem.config.cjs`) always starts the watcher. It polls every `POLL_INTERVAL_MS` (default 6 s, about one block) and reads one block behind the head, so the node has indexed what it reads; `/health` reports its cursor, lag and last poll. The e2e tests credit users directly via SQL.
- **Paused games** need a person: alerts go to the admin page (and `ALERT_WEBHOOK_URL`), and someone has to own them. A withdrawal settles itself: every signed tx expires 100 blocks after signing, so one that never lands is refunded once the chain is past it and the wallet's sequence shows it was never used. Only a contradiction (sequence used, tx not found) goes to a person.
- **Single gateway process**: no horizontal scaling. All rooms live in one process's memory. Snapshots go to Redis every 5 s, which is enough for crash recovery but not for multi-instance deployments.
