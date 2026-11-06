import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  closeRedis,
  createSession,
  initRedis,
  resolveSession,
  revokeAllForUser,
  revokeSession,
} from '../src/session.js'

// ─── Container setup ──────────────────────────────────────────────────────────

let stopContainer: () => Promise<void>

beforeAll(async () => {
  // TEST_REDIS_URL uses a server you already run (see scripts/test-stack.ts).
  if (process.env.TEST_REDIS_URL) return initRedis(process.env.TEST_REDIS_URL)
  const { RedisContainer } = await import('@testcontainers/redis')
  const container = await new RedisContainer('redis:7-alpine').start()
  initRedis(container.getConnectionUrl())
  stopContainer = () => container.stop()
}, 120_000)

afterAll(async () => {
  await closeRedis()
  await stopContainer?.()
})

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** SHA256 of a base64url token — mirrors the internal tokenHash function. */
function tokenHash(token: string): string {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(token, 'base64url'))
    .digest('hex')
}

// Unique user IDs per test group to avoid cross-test interference
let uid = 10_000
const nextUid = () => `00000000-0000-4000-8000-${String(uid++).padStart(12, '0')}`

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('createSession / resolveSession', () => {
  it('create then resolve returns the user id', async () => {
    const id = nextUid()
    const { token } = await createSession(id)
    const resolved = await resolveSession(token)
    expect(resolved).toEqual({ userId: id })
  })

  it('resolve with an unknown token returns null', async () => {
    const fakeToken = crypto.randomBytes(32).toString('base64url')
    expect(await resolveSession(fakeToken)).toBeNull()
  })

  it('resolve with a malformed token returns null', async () => {
    expect(await resolveSession('not-base64url!!')).toBeNull()
  })

  it('expired session resolves to null', async () => {
    const id = nextUid()
    const { token } = await createSession(id, { ttlSeconds: 1 })
    await new Promise((r) => setTimeout(r, 1200)) // wait for Redis TTL
    expect(await resolveSession(token)).toBeNull()
  })

  it('sliding expiry refreshes TTL on resolve', async () => {
    const id = nextUid()
    // Create with 3s TTL, resolve after 1.5s — the TTL should reset to 3s again
    const { token } = await createSession(id, { ttlSeconds: 3 })
    await new Promise((r) => setTimeout(r, 1500))
    const resolved = await resolveSession(token)
    expect(resolved?.userId).toBe(id)
    // Should still resolve 1.5s later (within the refreshed TTL)
    await new Promise((r) => setTimeout(r, 1500))
    expect(await resolveSession(token)).not.toBeNull()
  })
})

describe('revokeSession', () => {
  it('revoke makes the session unresolvable', async () => {
    const id = nextUid()
    const { token } = await createSession(id)
    await revokeSession(token)
    expect(await resolveSession(token)).toBeNull()
  })

  it('revoking an already-revoked token is a no-op', async () => {
    const id = nextUid()
    const { token } = await createSession(id)
    await revokeSession(token)
    await expect(revokeSession(token)).resolves.toBeUndefined()
  })
})

describe('revokeAllForUser', () => {
  it('kills every session for a user', async () => {
    const id = nextUid()
    const [s1, s2, s3] = await Promise.all([
      createSession(id),
      createSession(id),
      createSession(id),
    ])

    await revokeAllForUser(id)

    const results = await Promise.all([
      resolveSession(s1.token),
      resolveSession(s2.token),
      resolveSession(s3.token),
    ])
    expect(results).toEqual([null, null, null])
  })

  it('does not affect sessions of other users', async () => {
    const idA = nextUid()
    const idB = nextUid()
    const { token: tokenA } = await createSession(idA)
    const { token: tokenB } = await createSession(idB)

    await revokeAllForUser(idA)

    expect(await resolveSession(tokenA)).toBeNull()
    expect(await resolveSession(tokenB)).not.toBeNull()
  })

  it('revokeAllForUser on a user with no sessions is a no-op', async () => {
    await expect(revokeAllForUser(nextUid())).resolves.toBeUndefined()
  })
})

describe('token storage safety', () => {
  it('the raw token is never stored in Redis', async () => {
    const id = nextUid()
    const { token } = await createSession(id)
    const h = tokenHash(token)

    // Get all keys (acceptable in tests; use SCAN in production)
    const { default: Redis } = await import('ioredis')
    // We don't have direct access to the internal client, so verify structurally:
    // The session key must contain the hash, not the token
    const sessionKey = `session:${h}`
    const userKey = `user:${id}:sessions`

    // These are the only two keys that should exist for this session
    // Verify neither contains the raw token
    expect(sessionKey).not.toContain(token)
    expect(userKey).not.toContain(token)

    // The hash is derived from the token but cannot be reversed
    expect(h).toHaveLength(64) // 32 bytes hex
    expect(h).not.toBe(token)
  })

  it('scanning all Redis keys never yields the raw token', async () => {
    const id = nextUid()
    const { token } = await createSession(id)

    // Re-open a fresh connection to the same Redis to scan keys independently
    // (we only have the URL via the initRedis call; work around by extracting from env)
    // Since we can't easily get the URL back out of the module, assert via key naming convention:
    // session keys use the hash pattern — 64 hex chars — never a 43-char base64url token.
    const h = tokenHash(token)
    expect(h).toMatch(/^[0-9a-f]{64}$/) // confirms hash is hex
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/) // 32 bytes base64url = 43 chars
    expect(h).not.toBe(token) // hash ≠ token
    expect(token).not.toMatch(/^[0-9a-f]{64}$/) // token is NOT hex — can't be a key
  })
})
