import crypto from 'node:crypto'
import { Redis } from 'ioredis'

// ─── Bootstrap ───────────────────────────────────────────────────────────────

let _redis: Redis | undefined

/** Call once at startup with the Redis connection URL. */
export function initRedis(url: string): void {
  _redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 3 })
}

export async function closeRedis(): Promise<void> {
  await _redis?.quit()
  _redis = undefined
}

function r(): Redis {
  if (!_redis) throw new Error('Redis not initialized — call initRedis() first')
  return _redis
}

// ─── Internal ────────────────────────────────────────────────────────────────

const SESSION_PREFIX = 'session:'
const USER_SET_PREFIX = 'user:'
const DEFAULT_TTL_S = 24 * 60 * 60 // 24 h

/**
 * Hash a session token before storing it.
 * We store SHA256(token_bytes), never the token itself.
 */
function tokenHash(token: string): string {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(token, 'base64url'))
    .digest('hex')
}

/** Encode session value as "<userId>:<originalTtlSeconds>". */
function encodeValue(userId: number, ttl: number): string {
  return `${userId}:${ttl}`
}

function decodeValue(raw: string): { userId: number; ttl: number } | null {
  const sep = raw.lastIndexOf(':')
  if (sep < 0) return null
  const userId = Number(raw.slice(0, sep))
  const ttl = Number(raw.slice(sep + 1))
  if (!Number.isFinite(userId) || !Number.isFinite(ttl)) return null
  return { userId, ttl }
}

// ─── Public API ──────────────────────────────────────────────────────────────

export interface Session {
  token: string
  expiresAt: Date
}

/**
 * Issue a new session for the given Telegram user.
 * Token = 32 random bytes encoded as base64url.
 * Only SHA256(token_bytes) is persisted — never the token itself.
 */
export async function createSession(
  telegramUserId: number,
  opts: { ttlSeconds?: number } = {},
): Promise<Session> {
  const ttl = opts.ttlSeconds ?? DEFAULT_TTL_S
  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new RangeError('ttlSeconds must be a positive integer')
  }
  const token = crypto.randomBytes(32).toString('base64url')
  const h = tokenHash(token)

  await r()
    .pipeline()
    .set(`${SESSION_PREFIX}${h}`, encodeValue(telegramUserId, ttl), 'EX', ttl)
    .sadd(`${USER_SET_PREFIX}${telegramUserId}:sessions`, h)
    .expire(`${USER_SET_PREFIX}${telegramUserId}:sessions`, ttl)
    .exec()

  return { token, expiresAt: new Date(Date.now() + ttl * 1000) }
}

/**
 * Resolve a session token.
 * Slides the TTL on hit (keeps active sessions alive).
 * Returns null for unknown, expired, or revoked tokens.
 * Never logs the token.
 */
export async function resolveSession(
  token: string,
): Promise<{ telegramUserId: number } | null> {
  const h = tokenHash(token)
  const key = `${SESSION_PREFIX}${h}`

  const raw = await r().get(key)
  if (!raw) return null

  const decoded = decodeValue(raw)
  if (!decoded) return null

  // Sliding expiry: reset TTL to original duration
  await r().pipeline()
    .expire(key, decoded.ttl)
    // Keep the session index only as long as at least one actively used session.
    .expire(`${USER_SET_PREFIX}${decoded.userId}:sessions`, decoded.ttl)
    .exec()

  return { telegramUserId: decoded.userId }
}

/** Revoke a single session by its token. */
export async function revokeSession(token: string): Promise<void> {
  const h = tokenHash(token)
  const key = `${SESSION_PREFIX}${h}`

  const raw = await r().get(key)
  if (!raw) return

  const decoded = decodeValue(raw)
  const pipeline = r().pipeline().del(key)
  if (decoded) pipeline.srem(`${USER_SET_PREFIX}${decoded.userId}:sessions`, h)
  await pipeline.exec()
}

/** Connectivity check for health endpoints. */
export async function pingRedis(): Promise<void> {
  await r().ping()
}

/** Revoke every active session for a user. */
export async function revokeAllForUser(telegramUserId: number): Promise<void> {
  const userSetKey = `${USER_SET_PREFIX}${telegramUserId}:sessions`
  const hashes = await r().smembers(userSetKey)
  if (hashes.length === 0) return

  const pipeline = r().pipeline()
  for (const h of hashes) pipeline.del(`${SESSION_PREFIX}${h}`)
  pipeline.del(userSetKey)
  await pipeline.exec()
}
