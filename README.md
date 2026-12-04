<p align="center">
  <img src="docs/logo.png" alt="MEOW" width="120" />
</p>

<h1 align="center">MEOW</h1>

<p align="center">
  <strong>Open-source poker & chess platform on Cosmos</strong><br/>
  Provably fair games with on-chain escrow settlement
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> &bull;
  <a href="#architecture">Architecture</a> &bull;
  <a href="#smart-contract">Smart Contract</a> &bull;
  <a href="#deployment">Deployment</a> &bull;
  <a href="#license">License</a>
</p>

---

<p align="center">
  <img src="docs/screenshot.png" alt="MEOW app — game lobby" width="360" />
</p>

## What is MEOW?

MEOW is a fully self-hostable poker and chess platform that settles games on **Cosmos Hub** via a CosmWasm escrow contract. Players join through a Telegram Mini App, connect their Keplr/Leap wallet, and play for real ATOM with provably fair shuffles.

### Features

- **Texas Hold'em Sit & Go** tournaments (2-6 players) with configurable blind structures
- **Chess** with time controls (5+0, 5+3, 10+0), wager support, and bot opponents
- **On-chain escrow** — poker and chess buy-ins are held by a CosmWasm smart contract, not the operator
- **Provably fair** — SHA-256 seed commitment on-chain before games start, revealed at settlement
- **Self-refund safety** — 4-hour ForceExpire timeout lets players reclaim funds if the server disappears
- **Free play mode** — zero-buy-in tables with AI bot opponents for practice
- **Real-time WebSocket** game engine with crash recovery via Redis snapshots
- **Telegram Mini App** frontend — no app store needed
- **Keplr/Leap wallet** integration for on-chain transactions

## Quickstart

### Prerequisites

- **Node.js** 22+
- **pnpm** 9+
- **PostgreSQL** 14+
- **Redis** 7+
- **Rust** 1.85 (for contract compilation only)

### Setup

```bash
# Clone
git clone https://github.com/tonyler/cosmos-poker.git meow
cd meow

# Install dependencies
pnpm install

# Configure environment
cp .env.example .env
# Edit .env with your database, Redis, and chain settings

# Run migrations
pnpm migrate

# Build everything
pnpm -r run build

# Start with PM2
pm2 start ecosystem.config.cjs
```

### Local Development

```bash
# The start script handles Postgres, Redis, migrations, build, and PM2
bash scripts/start.sh

# Stop everything
bash scripts/stop.sh
```

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                   Telegram Mini App                     │
│              (React + Vite + Tailwind)                  │
└──────────────┬──────────────────────┬───────────────────┘
               │ HTTP/REST            │ WebSocket
               ▼                      ▼
        ┌─────────────┐       ┌──────────────┐
        │   API        │──────│   Gateway     │
        │  (Fastify)   │ mgmt │  (ws server)  │
        └──────┬───────┘      └──────┬────────┘
               │                     │
        ┌──────┴─────────────────────┴────────┐
        │          Shared Packages            │
        │  @poker/table  @poker/sng           │
        │  @poker/chess  @poker/chess-match    │
        │  @poker/ledger @poker/auth           │
        │  @poker/chain                        │
        └──────┬──────────────────────────────┘
               │
     ┌─────────┴──────────┐
     │   PostgreSQL        │    ┌─────────────────┐
     │   (game state,      │    │  Redis           │
     │    ledger, users)   │    │  (sessions,      │
     └─────────────────────┘    │   snapshots)     │
                                └─────────────────┘
                                        │
                              ┌─────────┴─────────┐
                              │  Cosmos Hub        │
                              │  (escrow contract, │
                              │   ATOM settlement) │
                              └───────────────────┘
```

### Packages

| Package | Description |
|---------|-------------|
| `apps/miniapp` | Telegram Mini App frontend (React, Vite) |
| `packages/api` | REST API server (Fastify) — auth, game management, admin |
| `packages/gateway` | WebSocket server — real-time game rooms with crash recovery |
| `packages/table` | Poker engine — pure-function state machine for Texas Hold'em |
| `packages/sng` | Sit & Go tournament logic — registration, seating, payouts |
| `packages/chess` | Chess engine — move validation, clocks, bot integration |
| `packages/chess-match` | Chess match lifecycle — creation, results, DB persistence |
| `packages/chain` | Cosmos chain integration — deposits, withdrawals, escrow |
| `packages/ledger` | User ledger — balances, transactions, solvency checks |
| `packages/auth` | Session management — Telegram auth, wallet auth, Redis sessions |
| `contracts/escrow` | CosmWasm smart contract — on-chain game escrow |

## Smart Contract

The escrow contract (`contracts/escrow/`) is a CosmWasm smart contract deployed on Cosmos Hub that holds player buy-ins and enforces fair settlement for both poker and chess.

### How It Works

1. **Operator creates a game** (poker SNG or chess match) with a SHA-256 seed commitment (`seed_hash`)
2. **Players join** by sending exact buy-in amount to the contract (2 for chess, 2-6 for poker)
3. **Operator settles** with payout distribution and seed reveal — contract verifies `sha256(seed_reveal) == seed_hash`
4. **Players claim** their winnings directly from the contract
5. **Safety timeout** — if the operator disappears, any player can call `ForceExpire` after 4 hours to cancel and self-refund

For chess, the winner takes the full prize pool (2× buy-in), or on draw each player gets their buy-in back. Free matches and bot games remain custodial.

### Contract Security

- On-chain SHA-256 seed verification (provably fair)
- Payout addresses must be actual game participants
- Duplicate payout rejection
- Input validation (buy-in > 0, 2-9 players, valid seed hash)
- 5-minute settlement buffer before expiry (prevents race conditions)
- Operator rotation support
- Game deletion after all claims (storage cleanup)

### Building the Contract

```bash
cd contracts/escrow

# Run tests
cargo +1.85.0 test

# Build optimized wasm
cargo +1.85.0 build --release --target wasm32-unknown-unknown
wasm-opt -Oz target/wasm32-unknown-unknown/release/poker_escrow.wasm -o poker_escrow.wasm

# Deploy (requires WITHDRAWAL_MNEMONIC in .env)
node deploy_v3.mjs
```

## Deployment

### One-Command Server Setup

```bash
# On a fresh Ubuntu/Debian server:
bash scripts/deploy-setup.sh

# This will:
# - Install Node.js, pnpm, PostgreSQL, Redis, Nginx, PM2
# - Generate secrets (ADMIN_TOKEN, GATEWAY_MGMT_SECRET, DB password)
# - Generate a Cosmos wallet (DEPOSIT_ADDRESS + WITHDRAWAL_MNEMONIC)
# - Run migrations and build
# - Configure Nginx reverse proxy with SSL
# - Start all services via PM2
```

### PM2 Services

| Service | Description |
|---------|-------------|
| `poker-api` | REST API on `PORT` (default 3006) |
| `poker-gateway` | WebSocket server on `GATEWAY_WS_PORT` (default 4006) |
| `poker-watcher` | Deposit watcher — polls Cosmos chain for incoming transactions |
| `poker-withdrawal-worker` | Signs and broadcasts withdrawal transactions |
| `poker-free-bots` | AI bot service for free play tables |

### Environment Variables

See [`.env.example`](.env.example) for the full list. Key variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `REDIS_URL` | Yes | Redis connection string |
| `DEPOSIT_ADDRESS` | Yes | Cosmos address for receiving deposits |
| `RPC_URL` | No | Cosmos RPC endpoint (enables chain features) |
| `WITHDRAWAL_MNEMONIC` | No | Operator wallet mnemonic (enables withdrawals) |
| `ESCROW_CONTRACT` | No | CosmWasm contract address (enables on-chain escrow) |
| `ADMIN_TOKEN` | No | Enables admin dashboard at `/api/admin` |

### Telegram Bot Setup

1. Create a bot via [@BotFather](https://t.me/BotFather)
2. Enable the Mini App and set the URL to your domain
3. Configure the WebSocket URL in the miniapp build: `VITE_WS_URL=wss://yourdomain.com/ws`

## Database

Migrations live in `migrations/` and run automatically via `pnpm migrate`:

```bash
pnpm migrate          # Apply all pending migrations
pnpm migrate --status # Show migration status
```

## Admin

Set `ADMIN_TOKEN` (at least 32 chars, e.g. `openssl rand -hex 32`) to enable the admin dashboard. Access it at `/api/admin` with the token as Bearer auth.

The admin panel shows:
- Active games and their status
- Player balances and transaction history
- Solvency reports (on-chain vs. off-chain balance reconciliation)
- Withdrawal queue management

## Contributing

Contributions are welcome! This is an open-source project and we'd love your help.

1. Fork the repo
2. Create a feature branch (`git checkout -b feat/my-feature`)
3. Run tests (`pnpm -r run test`)
4. Submit a PR

## License

[MIT](LICENSE) — do whatever you want with it.
