import type { FastifyReply, FastifyRequest } from 'fastify'
import * as ledger from '@poker/ledger'
import { resolveSession } from '@poker/auth'

// Augment FastifyRequest so route handlers see these fields after authenticate runs
declare module 'fastify' {
  interface FastifyRequest {
    user?: { id: string; telegramId: number }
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

  // Resolve the ledger UUID for this telegram user
  const user = await ledger.getUserByTelegramId(BigInt(session.telegramUserId))
  if (!user) {
    return void reply.status(401).send({ error: 'Unauthorized' })
  }

  request.sessionToken = token
  request.user = { id: user.id, telegramId: Number(user.telegram_id) }
}

/** Rate-limit key generator for authenticated routes: one bucket per session token. */
export function authedRateLimitKey(request: FastifyRequest): string {
  const auth = request.headers.authorization
  return auth?.startsWith('Bearer ') ? `sess:${auth.slice(7)}` : `ip:${request.ip}`
}
