import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import * as ledger from '@poker/ledger'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().regex(/^\d+$/).optional(), // bigint id as decimal string
})

export const ledgerRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * GET /api/ledger?limit=50&cursor=<id>
   * Keyset pagination, newest first. Only returns entries for the calling user.
   */
  fastify.get(
    '/api/ledger',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
    },
    async (request) => {
      const { limit, cursor } = querySchema.parse(request.query)
      const userId = request.user!.id // auth middleware guarantees this

      const entries = await ledger.getLedgerEntries(userId, {
        limit,
        beforeId: cursor ? BigInt(cursor) : undefined,
      })

      return {
        entries: entries.map((e) => ({
          id: String(e.id), // bigint → string
          amountUatom: String(e.amount_uatom), // bigint → string
          reason: e.reason,
          refType: e.ref_type,
          refId: e.ref_id,
          createdAt: e.created_at,
        })),
        // null signals "no more pages"
        nextCursor: entries.length === limit ? String(entries[entries.length - 1].id) : null,
      }
    },
  )
}
