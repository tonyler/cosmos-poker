<p align="center">
  <img src="docs/logo.png" alt="MEOW" width="120" />
</p>

<h1 align="center">MEOW</h1>

<p align="center">
  <strong>Open-source 3D poker and chess platform on Cosmos Hub</strong><br/>
  Zero-rake on-chain ATOM escrow, provably fair deals, and extensible tabletop games
</p>

<p align="center">
  <a href="#visual-tour">3D Visuals</a> &bull;
  <a href="#quickstart">Quickstart</a> &bull;
  <a href="#architecture">Architecture</a> &bull;
  <a href="#cosmos-hub-escrow">Cosmos Hub Escrow</a> &bull;
  <a href="#adding-a-game">Adding a Game</a> &bull;
  <a href="#support-meow">Support</a> &bull;
  <a href="#license">License</a>
</p>

---

<p align="center">
  <img src="docs/images/lounge-desktop.png" alt="MEOW 3D Lounge with poker cards, chips, and chess board" width="100%" />
</p>

## What is MEOW?

MEOW is a non-profit, self-hostable tabletop gaming platform built for **Cosmos Hub** (`cosmoshub-4`). Players connect Keplr directly in the browser on desktop or mobile, sit at real-time 3D poker and chess tables, and wager real ATOM with **100% pot payout (0% rake)** and gas sponsored through Cosmos `x/feegrant`.

### Key Features

- **First-Person 3D Tabletop Graphics:** Custom Three.js and WebGL scenes for the shared lounge, 3D Texas Hold'em tables with animated cat avatars, and a first-person 3D chess board with matte ivory and charcoal pieces.
- **Texas Hold'em Sit & Go:** 4 to 6 player tables (2 to 6 supported in the engine) with configurable blind structures, provably fair SHA-256 deal commitments, and side-pot conservation.
- **Chess with Time Controls:** 5+0, 5+3, and 10+0 matches with on-chain ATOM wagers, draw/resign flows, and free bot opponents.
- **Zero-Rake 2-Wallet Cosmos Escrow:** Player buy-ins sit in a dedicated escrow address (`WALLET_ESCROW_ADDRESS`) completely separate from the gas sponsor wallet (`WALLET_FEE_GRANTER`), keeping `balance === received - paid` verifiable on-chain.
- **Sponsored Gas (`x/feegrant`):** On-chain `AllowedMsgAllowance` (restricted to `MsgSend`) covers payout and buy-in gas with strict anti-drain caps and reserve fail-closed checks.
- **Extensible Game Registry:** Built so new tabletop games plug cleanly into the database, API escrow adapter, WebSocket gateway, and miniapp UI. See [`docs/ADDING_A_GAME.md`](docs/ADDING_A_GAME.md).
- **Formally Verified Accounting:** Independent state-machine invariants verified in Blood ([`docs/qa/blood/`](docs/qa/blood/)) alongside unit, database, escrow, and headless Chromium suites.
- **Free Play Mode:** Zero-buy-in poker and chess tables with AI bots so anyone can browse the lobby and play with zero ATOM or gas (Keplr sign-in uses a free off-chain signature).

## Visual Tour

### 3D First-Person Poker

Real-time WebGL poker tables with animated 3D cat characters, 3D chip stacks, tactile first-person cards, and showdown highlights.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/poker-3d-table.png" alt="MEOW 3D Poker Table gameplay" width="100%" />
    </td>
    <td width="50%">
      <img src="docs/images/poker-3d-showdown.png" alt="MEOW 3D Poker Showdown with winning crown" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center"><em>Live 3D table action with 4 cat avatars and tactile bet controls</em></td>
    <td align="center"><em>Showdown hand evaluation and winning crown animation</em></td>
  </tr>
</table>

### 3D First-Person Chess

Play across the felt table against a 3D tuxedo cat opponent with matte ivory and charcoal pieces, highlighted target squares, and live clocks.

<p align="center">
  <img src="docs/images/chess-3d-desktop.png" alt="MEOW 3D First-Person Chess board with cat opponent" width="100%" />
</p>

### Mobile Web Experience

Responsive 3D rendering and one-thumb controls designed for phones and small screens (320px and up).

<table>
  <tr>
    <td width="27%" align="center">
      <img src="docs/images/lounge-mobile.png" alt="MEOW Mobile 3D Lounge" width="100%" />
    </td>
    <td width="27%" align="center">
      <img src="docs/images/poker-3d-mobile.png" alt="MEOW Mobile 3D Poker" width="100%" />
    </td>
    <td width="46%" align="center">
      <img src="docs/images/chess-3d-mobile.png" alt="MEOW Mobile 3D Chess progression" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center"><em>3D Lounge</em></td>
    <td align="center"><em>3D Poker Table</em></td>
    <td align="center"><em>3D Chess: move, target, checkmate</em></td>
  </tr>
</table>

## Quickstart

### Prerequisites

- **Node.js** 22+
- **pnpm** 9+
- **PostgreSQL** 16+
- **Redis** 7+

### Setup

```bash
# Clone
git clone https://github.com/tonyler/cosmos-poker.git meow
cd meow

# Install dependencies
pnpm install --frozen-lockfile

# Configure runtime environment
cp .env.example .env
# Edit .env with PostgreSQL, Redis, RPC_URL, WALLET_ESCROW_ADDRESS, and WALLET_FEE_GRANTER

# Create isolated worker secrets (chmod 600, gitignored)
# Only poker-wallet-worker reads .env.wallet-worker (WALLET_SIGNER_MNEMONIC, WALLET_SPONSOR_MNEMONIC)

# Apply database migrations (001 through 013)
pnpm migrate

# Build packages and miniapp
pnpm -r run build

# Run preflight verification
pnpm preflight

# Start all services with PM2
pm2 start ecosystem.config.cjs --update-env
```

### Local Development

```bash
# Start Postgres, Redis, migrations, build, and stack
bash scripts/start.sh

# Run full workspace tests
pnpm --filter "./packages/*" --workspace-concurrency=1 test
pnpm --filter @poker/miniapp test
```

## Architecture

```
+---------------------------------------------------------+
|                   Web App (Desktop/Mobile)              |
|         (React + Vite + Three.js WebGL + Zustand)       |
+---------------------+----------------------+------------+
                      | HTTP/REST            | WebSocket
                      v                      v
               +--------------+       +--------------+
               |  poker-api   |------>| poker-gateway|
               |  (Fastify)   | mgmt  | (ws server)  |
               +------+-------+       +------+-------+
                      |                      |
               +------+----------------------+-------+
               |           Shared Packages           |
               |  @poker/table   @poker/sng          |
               |  @poker/chess   @poker/chess-match  |
               |  @poker/ledger  @poker/auth         |
               |  @poker/chain                       |
               +------+------------------------------+
                      |
        +-------------+--------------+
        |                            |
        v                            v
+---------------+            +---------------+
|  PostgreSQL   |            |     Redis     |
| (games,escrow,|            |  (sessions,   |
|  users,moves) |            |   snapshots)  |
+-------+-------+            +---------------+
        |
        v
+--------------------------------------------+
|     poker-wallet-worker (key-isolated)     |
|     loads .env.wallet-worker exclusively   |
+---------------------+----------------------+
                      |
                      v
+--------------------------------------------+
|         Cosmos Hub (cosmoshub-4)           |
|  WALLET_ESCROW_ADDRESS (100% pot, 0 gas)   |
|  WALLET_FEE_GRANTER    (x/feegrant gas)    |
+--------------------------------------------+
```

### Packages

| Package | Description |
|---------|-------------|
| `apps/miniapp` | React + Vite + Three.js frontend with 3D lounge, 3D poker, 3D chess, and Keplr wallet integration |
| `packages/api` | Fastify REST API: auth, game lifecycle, wallet escrow tickets, health, and admin |
| `packages/gateway` | WebSocket server for real-time poker and chess rooms with Redis crash recovery |
| `packages/table` | Pure-function Texas Hold'em state machine, side pots, and provably fair deal verifier |
| `packages/sng` | Sit & Go tournament registration, seating, and settlement logic |
| `packages/chess` | Chess rules, move validation, clocks, and AI bot opponents |
| `packages/chess-match` | Chess match lifecycle, PGN persistence, and result recording |
| `packages/chain` | Cosmos Hub wallet escrow, `x/feegrant` sponsorship, tx decoding, and network guards |
| `packages/ledger` | Double-entry integer microATOM ledger, solvency checks, and escrow game registry |
| `packages/auth` | Keplr wallet signature challenge auth and hashed Redis sessions |

## Cosmos Hub Escrow

MEOW uses a dedicated **2-wallet Cosmos Hub escrow** model (`WALLET_ESCROW_ENABLED=true`) with zero smart-contract complexity and zero rake. Paid buy-ins are held by the operator-managed escrow wallet (no smart contract, open-source software provided as-is with no warranty); players should only send buy-ins through the in-app Keplr prompt and never manually transfer funds to the escrow address.

1. **Separated Wallets:**
   - `WALLET_ESCROW_ADDRESS` holds only player game pots and never pays gas, keeping `on_chain_balance === received - paid`.
   - `WALLET_FEE_GRANTER` funds gas through on-chain `x/feegrant` (`AllowedMsgAllowance` restricted exclusively to `/cosmos.bank.v1beta1.MsgSend`) for both escrow payouts and capped player buy-ins.
2. **Key Isolation:**
   - Signing mnemonics live solely in `.env.wallet-worker` (`chmod 600`, gitignored) and are loaded only by `poker-wallet-worker` in [`ecosystem.config.cjs`](ecosystem.config.cjs).
   - `poker-api` and `poker-gateway` run completely keyless.
3. **Fail-Closed Reconciliation:**
   - Every deposit, refund, and payout is verified against on-chain finality (`WALLET_CONFIRMATIONS=3`), integer microATOM conservation, and anti-drain sponsor reserve limits.
   - Unexpected funds or sequence mismatches halt automated payouts for operator inspection rather than risking user funds.

### PM2 Services

| Service | Description |
|---------|-------------|
| `poker-api` | Keyless REST API on `PORT` (default `3006`) |
| `poker-gateway` | Keyless WebSocket server on `GATEWAY_WS_PORT` (default `4006`) |
| `poker-wallet-worker` | Isolated Cosmos escrow reconciliation, payout, and `x/feegrant` worker |
| `poker-free-bots` | Optional AI bot service for free-play tables (`FREE_BOTS_ENABLED=true`) |

### Key Environment Variables

See [`.env.example`](.env.example) for the complete template.

| Variable | Location | Description |
|----------|----------|-------------|
| `DATABASE_URL` | `.env` | PostgreSQL connection string |
| `REDIS_URL` | `.env` | Redis connection string |
| `CHAIN_ID` | `.env` | Locked to `cosmoshub-4` for mainnet |
| `RPC_URL` | `.env` | Cosmos Hub RPC endpoint |
| `WALLET_ESCROW_ENABLED` | `.env` | Set `true` to enable 2-wallet Cosmos escrow |
| `WALLET_ESCROW_ADDRESS` | `.env` | Public Cosmos address holding player game pots |
| `WALLET_FEE_GRANTER` | `.env` | Public Cosmos address sponsoring `x/feegrant` gas |
| `WALLET_START_HEIGHT` | `.env` | First Cosmos Hub block height scanned by the worker |
| `WALLET_SIGNER_MNEMONIC` | `.env.wallet-worker` | Escrow signing key (worker only) |
| `WALLET_SPONSOR_MNEMONIC` | `.env.wallet-worker` | Fee-granter signing key (worker only) |
| `ADMIN_TOKEN` | `.env` | Optional 32+ char token enabling `/api/admin` |

## Adding a Game

MEOW is structured around pluggable game registries across PostgreSQL (`migrations/013_wallet_game_registry.sql`), the escrow API (`packages/api/src/wallet-games.ts`), the WebSocket gateway (`packages/gateway/src/game-module.ts`), and the frontend (`apps/miniapp/src/games/registry.ts`).

Follow [`docs/ADDING_A_GAME.md`](docs/ADDING_A_GAME.md) to add a new tabletop game (such as Backgammon, Checkers, or Dominoes) without rewriting escrow, wallet, or lobby code.

## Verification & QA

- **Automated Test Suites:** Unit, DB, wallet escrow, `x/feegrant`, admin, E2E, and UI regression tests run on every push in [`.github/workflows/verify.yml`](.github/workflows/verify.yml).
- **Formal Invariants (Blood):** Integer-only accounting proofs covering pot conservation, odd-chip splits, chess draws, code-19 replay, multi-seat games, and sponsor anti-drain caps live in [`docs/qa/blood/`](docs/qa/blood/).
- **Release Checklist:** See [`docs/qa/RELEASE_CHECKLIST.md`](docs/qa/RELEASE_CHECKLIST.md).

## Support MEOW

MEOW is a non-profit open-source project with **0% rake** on every game. Hosting, RPC infrastructure, and sponsored transaction gas are supported by community donations:

```
cosmos1exyxrpp3afkf4a2n5xp3ert63d46rdmhlsqrya
```

## Contributing

Contributions are welcome.

1. Fork the repo
2. Create a feature branch (`git checkout -b feat/my-feature`)
3. Run tests (`pnpm --filter "./packages/*" --workspace-concurrency=1 test && pnpm --filter @poker/miniapp test`)
4. Submit a pull request

## License

[MIT](LICENSE): free to use, modify, and self-host.
