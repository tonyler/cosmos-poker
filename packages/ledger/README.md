# @poker/ledger

Double-entry ledger package for the Telegram poker platform. Postgres via
`node-postgres`, migrations via `node-pg-migrate`. All amounts are `bigint`
microATOM — no floats, no rounding.

## Money

Every entry has an opposite entry on the house account (telegram_id 0), so
the ledger sums to zero. Each player's balance is in two pockets, and each
pocket sums to zero across everyone on its own:

- **cash**: deposits, and winnings paid from other players' cash. Withdrawable.
- **bonus**: the 10 ATOM welcome bonus, and winnings paid from bonus money.
  Playable, never withdrawable.

Buy-ins are paid from bonus first. A game's prize pool records how much of it
is bonus money (`sngs.prize_pool_bonus_uatom`) and pays that share out as
bonus, so bonus can move between players but never becomes cash: losing on
purpose to another account (chip dumping) moves no withdrawable money.
`getWithdrawableBalance` is the cash that open registrations don't need.

## Setup

```bash
# From repo root
pnpm install

# Start a dev Postgres (or use your own)
docker compose up -d postgres
```

## Running tests

```bash
cd packages/ledger
pnpm test        # Postgres via Testcontainers (Docker)
```

No Docker? `sandbox/sb test --all` runs every suite against the sandbox's Postgres and Redis (see `scripts/test-stack.ts`).

## Migrations

The schema is `migrations/001_schema.sql` at the repo root: `pnpm migrate`
from there.

## API

```typescript
import {
  init, close,
  createUser, getUserByTelegramId, getUserByMemoCode,
  getHouseUserId,
  getBalance,
  post,
  checkSolvency,
} from '@poker/ledger'

// Connect
init({ connectionString: process.env.DATABASE_URL })

// Create a player
const user = await createUser(123456789n)

// Deposit (double-entry: credit player, debit house)
const houseId = await getHouseUserId()
await post([
  { user_id: user.id, amount_uatom: 5_000_000n, reason: 'deposit',
    idempotency_key: 'deposit-tx-abc123' },
  { user_id: houseId, amount_uatom: -5_000_000n, reason: 'deposit',
    idempotency_key: 'deposit-tx-abc123-house' },
])

const balance = await getBalance(user.id)  // 5_000_000n

// Disconnect
await close()
```

### `post()` guarantees

| Property | Behaviour |
|---|---|
| Atomicity | All entries land or none do — single serializable transaction |
| Idempotency | If **any** key in the batch already exists, the whole batch is a no-op; previously committed entries are returned |
| Overdraft | After insert, any non-house user with a negative balance causes a full rollback |
| Concurrency | Serialization failures retry with jitter (default 5 attempts) |
| House account | `telegram_id = 0`; exempt from overdraft check — may go negative |
