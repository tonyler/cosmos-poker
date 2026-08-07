# @poker/auth

Telegram Mini App authentication and session management.

## What it does

- **initData verification** — validates Telegram's HMAC-signed `initData`
  query string per the official spec, including signature, age, and user
  shape checks.
- **Session store** — issues opaque session tokens backed by Redis, with
  sliding expiry, per-token revocation, and bulk user revocation.

## Security notes

**Never log `initData`, bot tokens, or session tokens.**
They are credentials. Treat them like passwords.

The session store hashes tokens with SHA-256 before writing to Redis.
The raw token is never stored. Resolving a session requires the original
token; the hash alone is useless to an attacker with Redis access.

## Setup

```bash
pnpm install
```

Required environment variables (when used outside tests):

| Variable | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Your bot's token from @BotFather |
| `REDIS_URL` | Redis connection URL (`redis://host:6379`) |

## API

### initData verification

```typescript
import { verifyInitData } from '@poker/auth'

const result = verifyInitData(
  req.headers['x-telegram-init-data'],
  process.env.TELEGRAM_BOT_TOKEN,
  { maxAgeSeconds: 3600 }, // default
)

if (!result.ok) {
  // result.reason: 'bad_hash' | 'expired' | 'malformed' | 'no_user'
  return res.status(401).json({ error: result.reason })
}

// result.user: TelegramUser, result.authDate: Date
```

### Sessions

```typescript
import { initRedis, createSession, resolveSession, revokeSession, revokeAllForUser } from '@poker/auth'

initRedis(process.env.REDIS_URL)

// On successful initData verification:
const { token, expiresAt } = await createSession(result.user.id)

// On each request (WebSocket or HTTP):
const session = await resolveSession(token) // slides TTL
if (!session) throw new Error('unauthenticated')

// Logout:
await revokeSession(token)

// Ban / kick all devices:
await revokeAllForUser(telegramUserId)
```

## Running tests

```bash
cd packages/auth
pnpm test
```

Tests use [Testcontainers](https://testcontainers.com/) — Docker must be running.
The `initdata` tests are pure (no containers).
The `session` tests spin up a `redis:7-alpine` container automatically.
