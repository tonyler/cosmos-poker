# @poker/api

Fastify HTTP server. Ties `@poker/auth` (initData verification + sessions)
and `@poker/ledger` (double-entry bookkeeping) together.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | ✓ | — | Postgres connection URL |
| `REDIS_URL` | ✓ | — | Redis connection URL |
| `TELEGRAM_BOT_TOKEN` | ✓ | — | Bot token from @BotFather |
| `DEPOSIT_ADDRESS` | ✓ | — | Cosmos address shown on GET /api/me |
| `PORT` | — | 3000 | Listen port |
| `HOST` | — | 0.0.0.0 | Bind address |
| `NODE_ENV` | — | development | `development` \| `test` \| `production` |
| `LOG_LEVEL` | — | info | `trace` … `silent` |

**Never log `initData`, session tokens, `Authorization` headers, or the bot token.**
These are credentials. They are redacted automatically in pino output but must
not appear in application-level log calls either.

## Running locally

```bash
# Start Postgres + Redis
docker compose up -d

# Run ledger migrations
cd packages/ledger
DATABASE_URL=postgres://postgres:postgres@localhost:5432/poker pnpm migrate
cd ../..

# Start API
cd packages/api
DATABASE_URL=postgres://postgres:postgres@localhost:5432/poker \
REDIS_URL=redis://localhost:6379 \
TELEGRAM_BOT_TOKEN=<your token> \
DEPOSIT_ADDRESS=cosmos1... \
  node dist/server.js
```

## Running tests

Testcontainers starts Postgres and Redis (Docker). No Docker? `sandbox/sb test --all` runs every suite against the sandbox's Postgres and Redis (see `scripts/test-stack.ts`).

```bash
cd packages/api
pnpm test
```

## Routes

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | /health | — | Shallow health check |
| GET | /health/deep | — | Checks Postgres + Redis; 503 if down |
| POST | /api/session | — | Verify initData, upsert user, issue token |
| DELETE | /api/session | Bearer | Revoke current session |
| GET | /api/me | Bearer | Profile + balance |
| GET | /api/ledger | Bearer | Paginated ledger entries (keyset) |

### Pagination

`GET /api/ledger?limit=50&cursor=<id>`

- Default `limit` = 50, max = 100
- `cursor` is the `id` of the last entry from the previous page
- Response: `{ entries: [...], nextCursor: string | null }`
- `nextCursor` is `null` when there are no more pages

### Error shape

```json
{ "error": "Human-readable message" }
```

All `bigint` amounts are serialized as JSON strings to avoid precision loss.

## Rate limits

| Route | Limit | Key |
|---|---|---|
| POST /api/session | 10 / minute | IP |
| Authenticated routes | 60 / minute | Bearer token |
