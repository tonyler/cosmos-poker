import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'
import * as chessMatch from '@poker/chess-match'
import type { Config } from '../config.js'

export const meRoutes: FastifyPluginAsync<{ appConfig: Config; pool: import('pg').Pool }> = async (
  fastify,
  { appConfig, pool },
) => {
  fastify.get(
    '/api/me',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
    },
    async (request) => {
      const { id, telegramId } = request.user!

      const [user, balance, available, activeGame, activeChessMatchId] = await Promise.all([
        ledger.getUserById(id),
        ledger.getBalance(id),
        ledger.getAvailableBalance(id),
        pool.query<{ sng_id: string }>(
          `SELECT r.sng_id FROM sng_registrations r
           JOIN sngs s ON s.id = r.sng_id
           JOIN room_registry rr ON rr.sng_id = s.id::text
           WHERE r.user_id = $1 AND r.unregistered_at IS NULL
             AND (s.status = 'starting' OR (s.status = 'running' AND r.finish_place IS NULL))
             AND rr.status = 'running'
           ORDER BY r.registered_at DESC LIMIT 1`,
          [id],
        ).then(res => res.rows[0]?.sng_id ?? null),
        chessMatch.getActiveMatchId(pool, id),
      ])

      // user will always exist — the auth middleware verified it
      return {
        id,
        telegramId,
        walletAddress: request.user!.walletAddress,
        memoCode: user!.memo_code,
        firstName: user!.first_name,
        username: user!.username,
        displayName: user!.display_name,
        customPhoto: user!.custom_photo,
        balanceUatom: String(balance), // bigint → string; JSON-safe
        availableBalanceUatom: String(available),
        withdrawalsEnabled: appConfig.WITHDRAWALS_ENABLED,
        depositAddress: appConfig.DEPOSIT_ADDRESS,
        isAdmin: false,
        activeGameId: activeGame,            // tableId/sngId if user is in a running poker game, else null
        activeChessMatchId: activeChessMatchId,  // matchId if user is in a running chess match, else null
      }
    },
  )

  fastify.patch(
    '/api/me',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
    },
    async (request, reply) => {
      const { id } = request.user!
      const body = request.body as Record<string, unknown>

      const opts: { displayName?: string | null; customPhoto?: string | null } = {}

      if ('displayName' in body) {
        if (body.displayName === null) {
          opts.displayName = null
        } else if (typeof body.displayName === 'string') {
          const trimmed = body.displayName.trim()
          if (trimmed.length > 32) return reply.code(400).send({ error: 'displayName must be 32 characters or fewer' })
          if (/[\x00-\x1f\x7f]/.test(trimmed)) return reply.code(400).send({ error: 'displayName contains invalid characters' })
          opts.displayName = trimmed || null
        } else {
          return reply.code(400).send({ error: 'displayName must be a string or null' })
        }
      }

      if ('customPhoto' in body) {
        if (body.customPhoto === null) {
          opts.customPhoto = null
        } else if (typeof body.customPhoto === 'string') {
          const p = body.customPhoto
          if (!p.startsWith('https://') && !p.startsWith('data:image/')) {
            return reply.code(400).send({ error: 'customPhoto must be an https:// URL or a data:image/ data URL' })
          }
          if (p.length > 150_000) return reply.code(400).send({ error: 'customPhoto exceeds 150 KB limit' })
          opts.customPhoto = p
        } else {
          return reply.code(400).send({ error: 'customPhoto must be a string or null' })
        }
      }

      await ledger.updateProfile(id, opts)
      const user = await ledger.getUserById(id)
      return { displayName: user!.display_name, customPhoto: user!.custom_photo }
    },
  )
}
