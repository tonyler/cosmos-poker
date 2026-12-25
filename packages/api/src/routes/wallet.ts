import type { FastifyPluginAsync } from 'fastify'
import type { WalletPolicy } from '@poker/chain'
import { cancelTicket, getPendingTicket } from '../wallet.js'
import type { Pool } from 'pg'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'

export const walletRoutes: FastifyPluginAsync<{ pool: Pool; wallet?: WalletPolicy }> = async (
  app,
  { pool, wallet },
) => {
  const options = {
    preHandler: [authenticate],
    config: {
      rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
    },
  }
  app.get('/api/wallet/pending', options, async (req, reply) => {
    const pending = await getPendingTicket(pool, req.user!.id, wallet)
    reply.header('Cache-Control', 'no-store')
    return { pending }
  })
  app.get('/api/wallet/:memo', options, async (req, reply) => {
    const { memo } = req.params as { memo: string }
    const {
      rows: [t],
    } = await pool.query(
      `SELECT t.status,t.game_type,t.game_id AS id,t.expires_at,
              g.status AS feegrant_status,g.error AS feegrant_error
       FROM wallet_tickets t
       LEFT JOIN wallet_feegrants g ON g.ticket=t.memo
       WHERE t.memo=$1 AND t.user_id=$2`,
      [memo, req.user!.id],
    )
    if (!t) return reply.status(404).send({ error: 'Ticket not found' })
    reply.header('Cache-Control', 'no-store')
    return {
      status: t.status,
      gameType: t.game_type,
      id: t.id,
      expiresAt: t.expires_at,
      feegrantStatus: t.feegrant_status ?? null,
      feegrantError: t.feegrant_error ?? null,
    }
  })
  // Only for cancellation before submission. A late successful send will refund.
  app.delete('/api/wallet/:memo', options, async (req, reply) => {
    const { memo } = req.params as { memo: string }
    if (!(await cancelTicket(pool, memo, req.user!.id)))
      return reply.status(409).send({ error: 'Ticket is no longer pending' })
    return { ok: true }
  })
}
