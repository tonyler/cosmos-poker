import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import * as ledger from '@poker/ledger'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().regex(/^\d+$/).optional(), // bigint id as decimal string
})

export const ledgerRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/game-history',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request) => {
      const games = await ledger.getGameHistory(request.user!.id)
      return games.map((game) => ({
        id: game.sng_id,
        registeredAt: game.registered_at,
        finishedAt: game.finished_at,
        status: game.status,
        buyInUatom: String(game.buyin_uatom),
        feeUatom: String(game.fee_uatom),
        finishPlace: game.finish_place,
        payoutUatom: game.payout_uatom === null ? null : String(game.payout_uatom),
      }))
    },
  )

  /**
   * GET /api/ledger?limit=50&cursor=<id> → { entries, nextCursor }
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

      const LABELS: Record<string, string> = {
        deposit:        'Deposit',
        withdrawal:     'Withdrawal',
        withdrawal_gas: 'Network fee',
        buyin:          'Buy-in',
        payout:         'Winnings',
        entry_fee:      'Fee',
        adjustment:     'Balance adjustment',
        welcome_bonus:  'Welcome bonus',
      }

      function labelFor(e: (typeof entries)[number]): string {
        if (e.reason === 'adjustment' && e.ref_type === 'sng_id' && e.amount_uatom > 0n) return 'Refund'
        if (e.reason === 'adjustment' && e.amount_uatom > 0n) return 'Balance credit'
        if (e.reason === 'adjustment' && e.amount_uatom < 0n) return 'Balance deduction'
        return LABELS[e.reason] ?? e.reason
      }

      return {
        entries: entries.map((e) => ({
          id: String(e.id),
          type: e.reason,
          label: labelFor(e),
          amountUatom: String(e.amount_uatom),
          createdAt: e.created_at,
        })),
        // A full page may have more behind it; pass this back as ?cursor=.
        nextCursor: entries.length === limit ? String(entries[entries.length - 1]!.id) : null,
      }
    },
  )
}
