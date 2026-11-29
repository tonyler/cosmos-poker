# Cosmos Poker

Browser poker for real ATOM on Cosmos Hub: connect Keplr, deposit, play Sit & Go tournaments, withdraw on-chain.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-000000?logo=threedotjs&logoColor=white)
![Framer Motion](https://img.shields.io/badge/Framer_Motion-0055FF?logo=framer&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-000000?logo=fastify&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![CosmJS](https://img.shields.io/badge/CosmJS-2E3148)
![pnpm](https://img.shields.io/badge/pnpm-F69220?logo=pnpm&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-6E9F18?logo=vitest&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)

Status: in development. The production checklist in `AGENTS.md` tracks what is still open.

## Features

- **Sit & Go tournaments:** deal, betting, showdown and payout, with turn timeouts that auto-fold or check.
- **ATOM deposits and withdrawals:** a chain watcher credits deposits to a QR-code address, and a withdrawal worker pays out from a hot wallet.
- **Ledger with solvency checks:** a cron compares the on-chain balance with the ledger total and alerts on any drift.
- **Real-time tables** over a WebSocket gateway.
- **Free tables with filler bots** that only join 0-ATOM tables.
- **Admin page** with live table state and alerts to a webhook.
- **Mobile-first web app** with 3D table rendering.
- **Sandbox harness** for smoke tests and screenshots.

## Tech stack

| Part | Tech |
|---|---|
| Frontend | React 18, TypeScript, Vite, Three.js with react-three-fiber, Framer Motion, Zustand, qrcode.react |
| API | Fastify, PostgreSQL (pg, node-pg-migrate), Redis (ioredis) |
| Gateway | WebSocket server (ws) |
| Chain | Cosmos Hub mainnet (`cosmoshub-4`), CosmJS, Keplr |
| Tests | Vitest, Testing Library, Testcontainers for Postgres and Redis, Playwright |
| Monorepo | pnpm workspaces, PM2 config, Docker Compose |

## Installation

```bash
git clone https://github.com/tonyler/cosmos-poker.git
cd cosmos-poker
pnpm install
cp env.example .env
docker compose up -d     # Postgres on 5434, Redis on 6380
pnpm migrate
pnpm start
```

## Configuration

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `POSTGRES_PASSWORD`, `REDIS_URL` | Database and cache |
| `DEPOSIT_ADDRESS` | Cosmos address that receives deposits |
| `PORT`, `HOST`, `NODE_ENV`, `LOG_LEVEL` | API server |
| `GATEWAY_WS_PORT`, `GATEWAY_MGMT_PORT`, `GATEWAY_MGMT_URL` | WebSocket gateway |
| `TURN_TIMEOUT_MS` | Time to act before auto-fold or check |
| `CHAIN_ENABLED`, `RPC_URL`, `CHAIN_ID` | Deposit watcher and withdrawal worker |
| `WITHDRAWAL_MNEMONIC` | Hot wallet for withdrawals. Empty means watch-only |
| `SOLVENCY_INTERVAL_MS`, `SOLVENCY_DRIFT_THRESHOLD` | Solvency cron |
| `FREE_BOTS_ENABLED` | Filler bots on free tables |
| `ADMIN_TOKEN`, `ALERT_WEBHOOK_URL` | Admin page and alerts |

## Usage

```bash
pnpm start            # all services
pnpm e2e              # end-to-end tests
pnpm admin            # admin CLI
pnpm preflight        # pre-deploy checks
sandbox/sb up && sandbox/sb smoke
```

## Project structure

```
apps/miniapp/        web app
packages/
  api/               Fastify API
  gateway/           WebSocket gateway
  auth/              authentication
  table/, sng/       poker table logic and Sit & Go
  chain/, ledger/    deposits, withdrawals, ledger, reconciliation
  chess/, chess-match/  chess game packages
migrations/          database migrations
sandbox/             local harness and smoke tests
scripts/             start, migrate, admin, preflight
```

## License

No license file yet. All rights reserved by the author.
