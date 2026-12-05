import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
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

      const [user, activeGame, activeChessMatchId] = await Promise.all([
        ledger.getUserById(id),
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
        firstName: user!.first_name,
        username: user!.username,
        displayName: user!.display_name,
        customPhoto: user!.custom_photo,
        isAdmin: false,
        activeGameId: activeGame,
        activeChessMatchId: activeChessMatchId,
      }
    },
  )

  const patchMeSchema = z.object({
    displayName: z.string().nullable().optional(),
    customPhoto: z.string().nullable().optional(),
  }).strict()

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
      let body: z.infer<typeof patchMeSchema>
      try {
        body = patchMeSchema.parse(request.body)
      } catch {
        return reply.code(400).send({ error: 'Invalid request body' })
      }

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
          // ponytail: no server-side fetch of https URLs — add domain allowlist if that changes (SSRF)
          const ALLOWED_DATA_PREFIXES = ['data:image/png;', 'data:image/jpeg;', 'data:image/gif;', 'data:image/webp;']
          const isAllowedDataUrl = ALLOWED_DATA_PREFIXES.some(prefix => p.startsWith(prefix))
          if (!p.startsWith('https://') && !isAllowedDataUrl) {
            return reply.code(400).send({ error: 'customPhoto must be https:// or data:image/{png,jpeg,gif,webp}' })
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
