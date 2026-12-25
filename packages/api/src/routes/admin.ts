import crypto from 'node:crypto'
import fs from 'node:fs'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { walletTotals } from '@poker/chain'
import { ChessMatchError, resolvePausedMatch } from '@poker/chess-match'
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

    api.get('/api/admin/wallet', { config }, async () => {
      const [totals, cursor, review, legacy, joins, feeAlerts] = await Promise.all([
        walletTotals(pool),
        pool.query('SELECT chain_id,denom,height::text,healthy_at FROM wallet_cursor'),
        pool.query("SELECT hash,payment_id::text FROM wallet_attempts WHERE status='review'"),
        pool.query('SELECT * FROM legacy_escrow_review'),
        pool.query('SELECT * FROM legacy_join_review'),
        pool.query("SELECT id::text,reason,detail,created_at FROM alerts WHERE reason IN ('wallet_fee_low','wallet_fee_reserve_low','wallet_worker_paused') AND resolved_at IS NULL ORDER BY created_at DESC"),
      ])
      return { totals: Object.fromEntries(Object.entries(totals).map(([k,v]) => [k,String(v)])),
        cursor: cursor.rows[0] ?? null, review: review.rows, legacy: legacy.rows, legacyJoins: joins.rows, feeAlerts: feeAlerts.rows }
    })

    api.get('/api/admin/overview', { config }, async () => {
      const [alerts, games, books, actions, chess] = await Promise.all([
        pool.query(`SELECT id::text, reason, detail, created_at FROM alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 100`),
        sng.pausedGames(pool),
        // Buy-ins of games still in play are held in their prize pools and only
        // booked to the house when the game settles, so the books balance as
        // ledger total + in play = 0.
        pool.query<{ total: string; in_play: string; players: string; house: string }>(
          `SELECT COALESCE(SUM(l.amount_uatom), 0)::text AS total,
                  ((SELECT COALESCE(SUM(prize_pool_uatom), 0) FROM sngs
                    WHERE parent_id IS NULL AND wallet_creator IS NULL AND escrow_contract IS NULL AND status IN ('starting', 'running', 'needs_review'))
                   + (SELECT COALESCE(SUM(prize_pool_uatom), 0) FROM chess_matches WHERE NOT wallet_escrow AND escrow_contract IS NULL AND status = 'running'))::text AS in_play,
                  COALESCE(SUM(l.amount_uatom) FILTER (WHERE u.telegram_id IS DISTINCT FROM 0), 0)::text AS players,
                  COALESCE(SUM(l.amount_uatom) FILTER (WHERE u.telegram_id = 0), 0)::text AS house
           FROM ledger_entries l JOIN users u ON u.id = l.user_id`,
        ),
        pool.query(`SELECT operator, command, target_id, created_at FROM admin_actions ORDER BY created_at DESC LIMIT 20`),
        pool.query(`SELECT m.id, m.prize_pool_uatom::text, r.status AS room_status,
                           r.chess_state->>'turn' AS turn, r.chess_state->>'fen' AS fen,
                           (r.chess_state->>'result' IS NOT NULL OR h.match_id IS NOT NULL) AS has_result
                    FROM chess_matches m LEFT JOIN room_registry r ON r.table_id = m.id::text AND r.game_type = 'chess'
                    LEFT JOIN chess_histories h ON h.match_id = m.id::text
                    WHERE m.status = 'running' ORDER BY m.started_at DESC LIMIT 100`),
      ])
      return { alerts: alerts.rows, games, books: books.rows[0], actions: actions.rows, chess: chess.rows }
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

    api.post('/api/admin/chess/:id/:action', { config }, async (request, reply) => {
      const { id, action } = request.params as { id: string; action: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'No such chess match' })
      if (action !== 'retry' && action !== 'refund') return reply.status(400).send({ error: 'Use retry or refund' })
      try {
        await resolvePausedMatch(pool, id, action)
      } catch (err) {
        if (err instanceof ChessMatchError) {
          return reply.status(err.code === 'NOT_FOUND' ? 404 : 409).send({ error: err.message })
        }
        throw err
      }
      return { ok: true }
    })

    api.get('/api/admin/history', { config }, async () => {
      const { rows } = await pool.query<{
        id: string; status: string; kind: string; prize_pool_uatom: string
        buyin_uatom: string; template_name: string
        created_at: string; started_at: string | null; finished_at: string | null; cancelled_at: string | null
        has_hand_history: boolean
        real_players: Array<{ userId: string; name: string; wallet: string | null; place: number | null; payout: string | null }> | null
        withdrawals: Array<{ status: string; txhash: string | null; amount: string }> | null
      }>(`
        SELECT
          s.id::text,
          s.status,
          CASE WHEN s.starts_at IS NOT NULL THEN 'tournament' ELSE 'table' END AS kind,
          s.prize_pool_uatom::text,
          t.buyin_uatom::text,
          t.name AS template_name,
          s.created_at,
          s.started_at,
          s.finished_at,
          s.cancelled_at,
          EXISTS (SELECT 1 FROM hand_histories hh WHERE hh.sng_id = s.id::text) AS has_hand_history,
          (
            SELECT json_agg(json_build_object(
              'userId', u.id,
              'name', COALESCE(u.display_name, u.username, u.first_name, LEFT(u.id::text, 8)),
              'wallet', u.wallet_address,
              'place', sr.finish_place,
              'payout', sr.payout_uatom::text
            ) ORDER BY sr.finish_place NULLS LAST)
            FROM sng_registrations sr
            JOIN users u ON u.id = sr.user_id
            WHERE sr.sng_id = s.id AND sr.unregistered_at IS NULL AND u.wallet_address IS NOT NULL
          ) AS real_players,
          (
            SELECT json_agg(json_build_object('status', w.status, 'txhash', w.txhash, 'amount', w.net_uatom::text))
            FROM withdrawals w
            WHERE w.user_id IN (
              SELECT sr2.user_id FROM sng_registrations sr2
              JOIN users u2 ON u2.id = sr2.user_id
              WHERE sr2.sng_id = s.id AND sr2.unregistered_at IS NULL AND u2.wallet_address IS NOT NULL
            )
            AND w.created_at >= COALESCE(s.started_at, s.created_at)
          ) AS withdrawals
        FROM sngs s
        JOIN sng_templates t ON t.id = s.template_id
        WHERE s.parent_id IS NULL
          AND EXISTS (
            SELECT 1 FROM sng_registrations sr
            JOIN users u ON u.id = sr.user_id
            WHERE sr.sng_id = s.id AND sr.unregistered_at IS NULL AND u.wallet_address IS NOT NULL
          )
        ORDER BY s.created_at DESC
        LIMIT 200
      `)
      return rows
    })

    api.post('/api/admin/alerts/:id/resolve', { config }, async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!/^\d+$/.test(id)) return reply.status(404).send({ error: 'No such alert' })
      await pool.query(`UPDATE alerts SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL`, [id])
      return { ok: true }
    })
  })
}
