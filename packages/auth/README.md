# @poker/auth

Keplr wallet authentication and session management.

## What it does

- **Wallet sign-in** — issues a one-time challenge message; the player signs
  it with Keplr (`signArbitrary`, ADR-36: no transaction, no fee); the server
  verifies the signature and the wallet address becomes the account.
- **Session store** — issues opaque session tokens backed by Redis, with
  sliding expiry, per-token revocation, and bulk user revocation.

## Security notes

**Never log session tokens or `Authorization` headers.**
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
| `REDIS_URL` | Redis connection URL (`redis://host:6379`) |

## API

### Wallet sign-in

```typescript
import { issueChallenge, verifyWalletSignIn } from '@poker/auth'

// Step 1 — POST /api/session/wallet/challenge
const { message } = await issueChallenge(address)

// Step 2 — POST /api/session/wallet (after wallet signs the message)
const result = await verifyWalletSignIn({ address, pubKey, signature })
```

### Sessions

```typescript
import { initRedis, createSession, resolveSession, revokeSession, revokeAllForUser } from '@poker/auth'

initRedis(process.env.REDIS_URL)

// On successful wallet sign-in:
const { token, expiresAt } = await createSession(userId)

// On each request (WebSocket or HTTP):
const session = await resolveSession(token) // slides TTL
if (!session) throw new Error('unauthenticated')

// Logout:
await revokeSession(token)

// Ban / kick all devices:
await revokeAllForUser(userId)
```

## Running tests

```bash
cd packages/auth
pnpm test
```

The `session` tests start a Redis container (Docker), or use
`TEST_REDIS_URL`; `sandbox/sb test --all` sets it for you.
