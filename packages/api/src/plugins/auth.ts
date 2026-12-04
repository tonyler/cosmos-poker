import type { FastifyReply, FastifyRequest } from 'fastify'
import * as ledger from '@poker/ledger'
import { resolveSession } from '@poker/auth'

// Augment FastifyRequest so route handlers see these fields after authenticate runs
declare module 'fastify' {
  interface FastifyRequest {
    /** telegramId for a Telegram account, walletAddress for a wallet one. */
    user?: { id: string; telegramId: number | null; walletAddress: string | null }
    sessionToken?: string
  }
}

/**
 * preHandler that enforces `Authorization: Bearer <token>`.
 * Sets request.user and request.sessionToken on success.
 * Returns 401 for any auth failure — never leaks a specific reason.
 */
export async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const auth = request.headers.authorization
  if (!auth?.startsWith('Bearer ')) {
    return void reply.status(401).send({ error: 'Unauthorized' })
  }

  const token = auth.slice(7)
  const session = await resolveSession(token)
  if (!session) {
    return void reply.status(401).send({ error: 'Unauthorized' })
  }

  const user = await ledger.getUserById(session.userId)
  if (!user) {
    return void reply.status(401).send({ error: 'Unauthorized' })
  }

  request.sessionToken = token
  request.user = {
    id: user.id,
    telegramId: user.telegram_id === null ? null : Number(user.telegram_id),
    walletAddress: user.wallet_address,
  }
}

/**
 * Like authenticate but does NOT reject unauthenticated requests.
 * Sets request.user when a valid token is present; leaves it undefined otherwise.
 */
export async function optionalAuthenticate(request: FastifyRequest): Promise<void> {
  const auth = request.headers.authorization
  if (!auth?.startsWith('Bearer ')) return
  const token = auth.slice(7)
  const session = await resolveSession(token).catch(() => null)
  if (!session) return
  const user = await ledger.getUserById(session.userId).catch(() => null)
  if (!user) return
  request.sessionToken = token
  request.user = {
    id: user.id,
    telegramId: user.telegram_id === null ? null : Number(user.telegram_id),
    walletAddress: user.wallet_address,
  }
}

/** Rate-limit key generator for authenticated routes: one bucket per user or IP.
 * Uses the validated user ID (set by authenticate), never the raw token. Fake
 * tokens can't create fresh buckets because unauthenticated requests key on IP. */
export function authedRateLimitKey(request: FastifyRequest): string {
  return request.user ? `user:${request.user.id}` : `ip:${request.ip}`
}
