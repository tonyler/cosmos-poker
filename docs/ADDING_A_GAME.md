# Adding a New Board Game to MEOW

MEOW is structured so a new board game with on-chain ATOM wagers can be added
without changing the custodial wallet escrow accounting, receipt verification,
feegrant sponsorship, or payout signing logic.

All paid games share the same escrow core:
- **Zero rake (`fee_uatom = 0`)**: 100% of player buy-ins go into the game pot and are returned to winners or refunded to depositors.
- **Strict isolation**: `WALLET_ESCROW_ADDRESS` holds only player pots (`balance === received - paid`). Gas for payouts, refunds, and sponsored player buy-ins comes exclusively from `WALLET_FEE_GRANTER`.
- **Keyless API**: HTTP/WebSocket processes never hold mnemonics. They issue tickets and enqueue short-lived `x/feegrant` rows; only the isolated `poker-wallet-worker` signs transactions.

---

## Architecture Overview

```
Miniapp GameModule (apps/miniapp/src/games/)
  │  HTTP create / join + fundTicket()
  ▼
API Routes + EscrowGameModule (packages/api/src/wallet-games.ts)
  │  issueTicket() / ingestWalletTx() / cancelTicket() / expireWalletGames()
  ▼
Escrow Ledger Primitives (packages/ledger/src/wallet.ts)
  │  assertFunded() / settleWallet() / refundWallet()
  ▼
GatewayGameModule (packages/gateway/src/game-module.ts)
  │  Live WebSocket rooms, reconnect auto-join, room_registry recovery
```

---

## 5 Steps to Add a New Game (Example: `backgammon`)

Pick a lowercase game identifier matching `^[a-z][a-z0-9_-]{1,31}$` (e.g. `backgammon`).
Use the **same `id`** across the database (`game_type`), escrow registry, gateway module, and frontend registry.

### 1. Game Engine & Persistence (`packages/<game>/` + migration)

1. Create a pure state-machine package (like `packages/chess/`) with deterministic rules, move validation, timeout handling, and JSON serialization.
2. Add a SQL migration creating your match table (e.g. `backgammon_matches`) with:
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `status text` (`open`, `running`, `finished`, `cancelled`)
   - `creator_id uuid NOT NULL REFERENCES users(id)`
   - `buyin_uatom bigint NOT NULL DEFAULT 0 CHECK (buyin_uatom >= 0)`
   - `wallet_escrow boolean NOT NULL DEFAULT false`
   - Constraint ensuring paid matches have `fee_uatom = 0` and no bots (`NOT (wallet_escrow AND bot_match)`).
3. You do **not** need to alter `wallet_tickets`, `wallet_receipts`, `wallet_payments`, `wallet_attempts`, `wallet_feegrants`, or `room_registry`. Both `wallet_tickets(game_type, game_id)` and `room_registry(game_type)` already accept any valid game identifier.

### 2. Escrow Accounting Hooks (`@poker/ledger`)

Inside your match service's `SERIALIZABLE` database transactions, call the three escrow primitives from `@poker/ledger`:

- **Before starting a paid match** (with the match row locked `FOR UPDATE`):
  ```ts
  await assertFunded(db, 'backgammon', matchId, playerIds, buyinUatom)
  ```
- **When a waiting player leaves or a match is cancelled**:
  ```ts
  await refundWallet(db, 'backgammon', matchId, leavingUserId) // omit userId to refund everyone
  ```
- **When the match finishes** (awards must sum to the exact funded pot):
  ```ts
  const awards = new Map<string, bigint>([[winnerId, prizePool]])
  await settleWallet(db, 'backgammon', matchId, awards, prizePool)
  ```

`settleWallet` enforces `checkPot` (every awarded player funded the match, every award is non-negative, and `sum(awards) === pot === sum(held)`). The isolated `poker-wallet-worker` automatically picks up the resulting `wallet_payments` rows and broadcasts sponsored payouts.

### 3. Register an `EscrowGameModule` in the API (`packages/api/src/wallet-games.ts`)

Implement `EscrowGameModule` and register it via `registerEscrowGame(...)`:

```ts
import { registerEscrowGame, type EscrowGameModule } from './wallet-games.js'

export const backgammonEscrowGame: EscrowGameModule = {
  id: 'backgammon',
  async lockGame(db, id) {
    const { rows } = await db.query(
      `SELECT creator_id AS creator, buyin_uatom AS amount, 2 AS seats, status = 'open' AS open
       FROM backgammon_matches WHERE id = $1 AND wallet_escrow FOR UPDATE`,
      [id],
    )
    return rows[0]
  },
  async activeConflict(db, userId, exceptId) {
    return backgammon.activeConflict(db, userId, exceptId)
  },
  async onSeatFunded(db, id, userId, row) {
    if (userId !== row.creator) await backgammon.joinMatchInTx(db, id, userId)
  },
  async cancelUnfunded(db, id) {
    await db.query(
      `UPDATE backgammon_matches SET status = 'cancelled', cancelled_at = now()
       WHERE id = $1 AND NOT EXISTS (
         SELECT 1 FROM wallet_tickets
         WHERE game_type = 'backgammon' AND game_id = $1 AND status IN ('pending', 'held')
       )`,
      [id],
    )
  },
  async listStaleOpenIds(pool) {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM backgammon_matches
       WHERE wallet_escrow AND status = 'open' AND created_at < now() - interval '15 minutes'`,
    )
    return rows.map((r) => r.id)
  },
}

registerEscrowGame(backgammonEscrowGame)
```

Then mount your Fastify routes in `packages/api/src/app.ts`:
- For free matches (`buyInUatom === 0n`): join/start directly.
- For paid matches (`buyInUatom > 0n`): verify `await walletReady(pool, wallet)` (else `503 WALLET_CLOSED`), create the match with `walletEscrow: true`, and return `await issueTicket(pool, wallet, 'backgammon', matchId, userId)`.

### 4. Plug into the WebSocket Gateway (`packages/gateway/src/game-module.ts`)

1. Implement `GameRoom` (`id`, `isParticipant`, `join`, `leave`, `stop`, `destroy`) for live play, persisting state checkpoints in `room_registry` with `game_type = 'backgammon'`.
2. Wrap your rooms in a `GatewayGameModule` (`id`, `messageTypes`, `getRooms`, `handleMessage`, `syncRooms`, `closeAll`) and pass it to `new Gateway({ ..., gameModules: [...] })` or `gateway.registerGameModule(mod)`.
3. Gateway automatically handles:
   - Session authentication & per-message session revalidation,
   - Rate limiting across sockets,
   - Auto-subscribing reconnecting players on `auth`,
   - Dispatching messages matching `messageTypes` to `handleMessage`,
   - Periodic recovery via `gateway.syncGameModules()`,
   - Graceful teardown on `gateway.close()`.

### 5. Frontend Integration (`apps/miniapp/src/games/`)

1. Add an API client helper in `apps/miniapp/src/lib/` that calls `fundTicket(token, matchId, res.ticket, buyInUatom)` from `apps/miniapp/src/lib/api.ts`. `fundTicket` automatically waits for the isolated sponsor worker to activate the player's short-lived `x/feegrant`, invokes Keplr with byte-for-byte `SignDoc` verification, and polls `/api/wallet/:memo` until the deposit is confirmed (`held`).
2. Create `apps/miniapp/src/games/<game>.ts` implementing `GameModule` and register it in `apps/miniapp/src/games/registry.ts`.

---

## Pre-Release Verification Checklist for Any New Game

- [ ] **Unit & engine tests**: illegal moves, timeouts, draws/ties, disconnects, no hidden-information leaks in WebSocket broadcasts or logs.
- [ ] **Escrow accounting tests**: `issueTicket` -> `ingestWalletTx` -> `assertFunded` -> `settleWallet` (win + draw) and `refundWallet` (cancel + late deposit), verifying `balanced(await walletTotals(pool), chainBalance) === true` and `0` rake.
- [ ] **Anti-cheat**: server ignores client-supplied user IDs, amounts, or tx hashes; validates turn ownership and state transitions server-side.
- [ ] **Crash recovery**: killing and restarting Gateway mid-match restores state from `room_registry` and settles cleanly once.
- [ ] **CI green**: `pnpm -r build`, `pnpm typecheck:scripts`, `pnpm --filter "./packages/*" --workspace-concurrency=1 test`, `pnpm --filter @poker/miniapp test`, `pnpm test:admin`, and `pnpm e2e` all pass.
