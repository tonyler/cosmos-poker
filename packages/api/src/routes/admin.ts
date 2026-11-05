import crypto from 'node:crypto'
import fs from 'node:fs'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import * as sng from '@poker/sng'

const PAGE = fs.readFileSync(new URL('../../admin/index.html', import.meta.url), 'utf8')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RESOLUTIONS = new Set<sng.Resolution>(['settle', 'restart', 'refund'])

/** The admin page and its API: alerts, paused games and how to resolve them,
 * and the books. Only with ADMIN_TOKEN set; every call carries it as a bearer
 * token. The same actions are in `pnpm admin`. */
export const adminRoutes: FastifyPluginAsync<{ pool: Pool; adminToken?: string }> = async (fastify, { pool, adminToken }) => {
  if (!adminToken) return
  const expected = crypto.createHash('sha256').update(adminToken).digest()
  const authorized = (request: FastifyRequest) => {
    const given = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7) : ''
    return crypto.timingSafeEqual(crypto.createHash('sha256').update(given).digest(), expected)
  }
  const config = { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `admin:${req.ip}` } }

  fastify.get('/api/admin', async (_request, reply) => reply.type('text/html').send(PAGE))

  fastify.register(async (api) => {
    api.addHook('preHandler', async (request, reply) => {
      if (!authorized(request)) return reply.status(401).send({ error: 'Wrong admin token' })
    })

    api.get('/api/admin/overview', { config }, async () => {
      const [alerts, games, books, actions] = await Promise.all([
        pool.query(`SELECT id::text, reason, detail, created_at FROM alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 100`),
        sng.pausedGames(pool),
        // Buy-ins of games still in play are held in their prize pools and only
        // booked to the house when the game settles, so each pocket balances as
        // its ledger total + its money in play = 0. Cash is what the wallet owes
        // players; bonus is play money.
        pool.query<Record<string, string>>(
          `SELECT
             COALESCE(SUM(l.amount_uatom) FILTER (WHERE l.pocket = 'cash'), 0)::text AS cash_total,
             COALESCE(SUM(l.amount_uatom) FILTER (WHERE l.pocket = 'bonus'), 0)::text AS bonus_total,
             COALESCE(SUM(l.amount_uatom) FILTER (WHERE l.pocket = 'cash' AND u.telegram_id <> 0), 0)::text AS players_cash,
             COALESCE(SUM(l.amount_uatom) FILTER (WHERE l.pocket = 'bonus' AND u.telegram_id <> 0), 0)::text AS players_bonus,
             (SELECT COALESCE(SUM(prize_pool_uatom - prize_pool_bonus_uatom), 0) FROM sngs
              WHERE parent_id IS NULL AND status IN ('starting', 'running', 'needs_review'))::text AS in_play_cash,
             (SELECT COALESCE(SUM(prize_pool_bonus_uatom), 0) FROM sngs
              WHERE parent_id IS NULL AND status IN ('starting', 'running', 'needs_review'))::text AS in_play_bonus
           FROM ledger_entries l JOIN users u ON u.id = l.user_id`,
        ),
        pool.query(`SELECT operator, command, target_id, created_at FROM admin_actions ORDER BY created_at DESC LIMIT 20`),
      ])
      return { alerts: alerts.rows, games, books: books.rows[0], actions: actions.rows }
    })

    api.post('/api/admin/games/:id/:how', { config }, async (request, reply) => {
      const { id, how } = request.params as { id: string; how: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'No such game' })
      if (!RESOLUTIONS.has(how as sng.Resolution)) return reply.status(400).send({ error: 'Use settle, restart or refund' })
      try {
        await sng.resolveGame(pool, id, how as sng.Resolution, 'admin page')
      } catch (e) {
        if (e instanceof sng.SngError) return reply.status(409).send({ error: e.message })
        throw e
      }
      return { ok: true }
    })

    api.post('/api/admin/alerts/:id/resolve', { config }, async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!/^\d+$/.test(id)) return reply.status(404).send({ error: 'No such alert' })
      await pool.query(`UPDATE alerts SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL`, [id])
      return { ok: true }
    })
  })
}
