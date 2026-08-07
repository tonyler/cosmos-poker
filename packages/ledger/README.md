# @poker/ledger

Double-entry ledger package for the Telegram poker platform. Postgres via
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

Tests use [Testcontainers](https://testcontainers.com/) to spin up a real
Postgres instance automatically — no manual setup required. Docker must be
running.

```bash
cd packages/ledger
pnpm test
```

To watch during development:

```bash
pnpm test:watch
```

## Manual migration (against your own DB)

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/poker \
  pnpm migrate
```

Or use the docker-compose test DB on port 5433:

```bash
# Start it
docker compose up -d postgres-test

# Migrate
DATABASE_URL=postgres://postgres:postgres@localhost:5433/ledger_test \
  pnpm migrate
```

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
