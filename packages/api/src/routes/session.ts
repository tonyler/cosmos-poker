import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import * as ledger from '@poker/ledger'
import { createSession, revokeSession, verifyInitData } from '@poker/auth'
import { authenticate } from '../plugins/auth.js'
import type { Config } from '../config.js'

const bodySchema = z.object({
  initData: z.string().min(1),
})

/** The Telegram account a login is for, read before verification. A forged id
 * only spends its own budget, and verification still rejects it. */
export function loginRateLimitKey(req: { body?: unknown; ip: string }): string {
  const initData = (req.body as { initData?: unknown } | undefined)?.initData
  if (typeof initData === 'string') {
    try {
      const user = JSON.parse(new URLSearchParams(initData).get('user') ?? '') as { id?: unknown }
      if (typeof user.id === 'number' || typeof user.id === 'string') return `tg:${user.id}`
    } catch {
      // fall through to the address
    }
  }
  return `ip:${req.ip}`
}

export const sessionRoutes: FastifyPluginAsync<{ appConfig: Config }> = async (
  fastify,
  { appConfig },
) => {
  /**
   * POST /api/session — verify Telegram initData, upsert user, issue session token.
   * Rate-limited to 10 req/min per Telegram account. Not per IP: behind nginx
   * every request comes from the same address, and a tournament start sends
   * everyone in at once.
   * The 401 reason is logged server-side only — never echoed to the client.
   */
  fastify.post(
    '/api/session',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          // After body parsing, so the key can read initData.
          hook: 'preHandler',
          keyGenerator: loginRateLimitKey,
        },
      },
    },
    async (request, reply) => {
      const { initData } = bodySchema.parse(request.body)

      const result = verifyInitData(initData, appConfig.TELEGRAM_BOT_TOKEN)
      if (!result.ok) {
        // Log the real reason; send a generic message so clients can't enumerate checks
        request.log.warn({ reason: result.reason }, 'initData verification failed')
        return reply.status(401).send({ error: 'Authentication failed' })
      }

      // Upsert: read first, create on first login. Race is safe: createUser
      // has a UNIQUE constraint on telegram_id and we retry on memo_code collision.
      let user = await ledger.getUserByTelegramId(BigInt(result.user.id))
      if (!user) {
        try {
          user = await ledger.createUser(BigInt(result.user.id))
        } catch (e: any) {
          if (e.code === '23505') {
            // Lost race with a concurrent first-login request
            user = await ledger.getUserByTelegramId(BigInt(result.user.id))
          }
          if (!user) throw e
        }
      }

      // Idempotent: every player receives this once, even if they log in
      // concurrently or already had an account before this feature launched.
      await ledger.grantWelcomeBonus(user.id)

      const session = await createSession(result.user.id)

      // Store display name from verified initData (fire-and-forget)
      void ledger.setDisplayName(user.id, result.user.firstName ?? null, result.user.username ?? null, result.user.photoUrl ?? null)

      return {
        token: session.token,
        expiresAt: session.expiresAt,
        user: { id: user.id, memoCode: user.memo_code },
      }
    },
  )

  /**
   * DELETE /api/session — revoke the caller's current session.
   */
  fastify.delete(
    '/api/session',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (req) => `sess:${req.headers.authorization?.slice(7) ?? req.ip}`,
        },
      },
    },
    async (request, reply) => {
      await revokeSession(request.sessionToken!)
      return reply.status(204).send()
    },
  )
}
