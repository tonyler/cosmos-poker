import type { FastifyPluginAsync } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'
import { requestWithdrawal, WithdrawalError } from '@poker/chain'
import type { WithdrawalRow } from '@poker/chain'
import { hasFreshSolvency } from '../solvency-cron.js'
import { hasWithdrawnToday, recordWithdrawal } from '../daily-withdrawal-limit.js'

const createSchema = z.object({
  amountUatom: z.string().regex(/^\d+$/, 'must be a decimal integer string'),
  toAddress: z.string().min(1),
  idempotencyKey: z.string().uuid(),
})

function serializeWithdrawal(w: WithdrawalRow) {
  return {
    id: w.id,
    amountUatom: String(w.amount_uatom),
    feeUatom: String(w.fee_uatom),
    netUatom: String(w.net_uatom),
    toAddress: w.to_address,
    status: w.status,
    txhash: w.txhash,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  }
}

export const withdrawalRoutes: FastifyPluginAsync<{
  pool: Pool
  bech32Prefix?: string
  minWithdrawalUatom: number
  withdrawalFeeUatom: number
  maxPendingPerUser: number
  enabled: boolean
  /** A successful reconciliation must be newer than this before custody is released. */
  maxSolvencyAgeMs: number
}> = async (fastify, opts) => {
  const { pool, bech32Prefix, minWithdrawalUatom, withdrawalFeeUatom, maxPendingPerUser, enabled, maxSolvencyAgeMs } = opts
  const withdrawalConfig = { minWithdrawalUatom, withdrawalFeeUatom, maxPendingPerUser, bech32Prefix }
  const rateLimit = { max: 5, timeWindow: '1 minute', keyGenerator: authedRateLimitKey }

  fastify.post(
    '/api/withdrawals',
    { preHandler: [authenticate], config: { rateLimit } },
    async (request, reply) => {
      if (!enabled) return reply.status(503).send({ error: 'Withdrawals are temporarily unavailable' })
      // Never release custody funds while the independent chain/ledger check
      // reports a shortfall. This is intentionally fail-closed once a check
      // has run; an operator must reconcile and re-fund before payouts resume.
      if (!hasFreshSolvency(maxSolvencyAgeMs)) {
        return reply.status(503).send({ error: 'Withdrawals are paused pending a solvency reconciliation' })
      }
      const { amountUatom, toAddress, idempotencyKey } = createSchema.parse(request.body)
      const userId = request.user!.id
      if (hasWithdrawnToday(userId)) {
        return reply.status(429).send({ error: 'You can only withdraw once per day', code: 'DAILY_LIMIT_REACHED' })
      }
      try {
        const w = await requestWithdrawal(pool, userId, BigInt(amountUatom), toAddress, withdrawalConfig, idempotencyKey)
        recordWithdrawal(userId)
        return reply.status(201).send(serializeWithdrawal(w))
      } catch (e) {
        if (e instanceof WithdrawalError) {
          const status =
            e.code === 'INSUFFICIENT_BALANCE' ? 402
            : e.code === 'INVALID_ADDRESS' || e.code === 'WRONG_PREFIX' || e.code === 'NOT_OWN_WALLET' ? 400
            : 409
          return reply.status(status).send({ error: e.message, code: e.code })
        }
        throw e
      }
    },
  )

  fastify.get(
    '/api/withdrawals',
    { preHandler: [authenticate], config: { rateLimit } },
    async (request) => {
      const userId = request.user!.id
      const { rows } = await pool.query<WithdrawalRow>(
        `SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [userId],
      )
      return rows.map(serializeWithdrawal)
    },
  )
}
