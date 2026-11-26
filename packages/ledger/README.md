# @poker/ledger

Double-entry ledger package for the poker platform. Postgres via
`node-postgres`, migrations via `node-pg-migrate`. All amounts are `bigint`
microATOM — no floats, no rounding.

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

## Manual migration (against your own DB)

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5434/poker pnpm migrate
```

## API

```typescript
import {
  init, close,
  createWalletUser, getUserByWalletAddress, getUserByMemoCode,
  getHouseUserId,
  getBalance,
  post,
  checkSolvency,
} from '@poker/ledger'

// Connect
init({ connectionString: process.env.DATABASE_URL })

// Create a player (wallet sign-in)
const user = await createWalletUser('cosmos1abc...')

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
| House account | internal system account; exempt from overdraft check — may go negative |
