import type { FastifyPluginAsync } from 'fastify'
import type { Pool } from 'pg'
import { authenticate, optionalAuthenticate, authedRateLimitKey } from '../plugins/auth.js'
import * as sng from '@poker/sng'
import { SngError } from '@poker/sng'


/** Shape of the config object handed to the gateway when a room is created. */
export interface RoomTableConfig {
  sngId: string
  seats: { seatIndex: number; userId: string; startingChips: number }[]
  blindStructure: { level: number; smallBlind: number; bigBlind: number; ante: number; durationMs: number }[]
  buttonSeat: number
  turnTimeoutMs: number
  streetTransitionMs: number
  showdownTransitionMs: number
}

/** Called by the gateway integration layer (app.ts) when a new room must be created. */
export type OnSngStarted = (tableId: string, sngId: string, config: RoomTableConfig) => void | Promise<void>

export interface SngRouteOpts {
  pool: Pool
  /** If present, called after assignSeats when an SNG transitions to 'running'. */
  onSngStarted?: OnSngStarted
  /** Turn timeout forwarded to the table engine (ms). */
  turnTimeoutMs?: number
  streetTransitionMs?: number
  showdownTransitionMs?: number
  /** Optional pub/sub event publisher. Called on seat fills and game start. */
  publishEvent?: (channel: string, data: object) => void
  /** Optional hook to receive a trigger that advances tournaments immediately (e.g. on table finish). */
  onRegisterTick?: (trigger: () => void) => void
  /** Skip balance checks — lets anyone register without a deposit. For testing only. */
  freePlay?: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function atomToUatom(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const uatom = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  return uatom <= 9_000_000_000_000_000_000n ? uatom : null
}

function toSngInfo(detail: Awaited<ReturnType<typeof sng.getSng>>, userId: string | null) {
  if (!detail) return null
  const { template, registrations, registrant_count } = detail
  const myReg = userId ? registrations.find(r => r.user_id === userId && !r.unregistered_at) : undefined
  return {
    id: detail.id,
    buyIn: String(template.buyin_uatom),
    fee: String(template.fee_uatom),
    prize_pool_uatom: String(detail.prize_pool_uatom),
    botsEnabled: detail.allow_bots,
    // Tournament child tables reuse the tournament template (max_players=36),
    // but each physical table seats at most TABLE_SIZE players.
    maxPlayers: detail.parent_id ? Math.min(template.max_players, sng.TABLE_SIZE) : template.max_players,
    registeredCount: registrant_count,
    // DB uses 'registering'; client calls it 'open'
    status: detail.status === 'registering' ? 'open' : detail.status,
    myRegistered: Boolean(myReg),
    myFinishPlace: myReg?.finish_place ?? null,
    myPayoutUatom: String(myReg?.payout_uatom ?? 0n),
    // What settlement recorded for each player, once the game is finished.
    payoutsUatom: detail.status === 'finished'
      ? Object.fromEntries(registrations
          .filter(r => !r.unregistered_at && r.payout_uatom != null)
          .map(r => [r.user_id, String(r.payout_uatom)]))
      : null,
    startsAt: detail.starts_at,
    parentId: detail.parent_id,
    template: {
      buyin_uatom: String(template.buyin_uatom),
      fee_uatom: String(template.fee_uatom),
    },
  }
}

async function tournamentProgress(pool: Pool, tournamentId: string, userId: string): Promise<{ myTableId: string | null; tablesLeft: number }> {
  const [{ rows: [table] }, { rows: [{ left }] }] = await Promise.all([
    pool.query<{ id: string }>(
      `SELECT s.id FROM sngs s JOIN sng_registrations r ON r.sng_id = s.id
       WHERE s.parent_id = $1 AND s.status IN ('starting', 'running')
         AND r.user_id = $2 AND r.finish_place IS NULL
       LIMIT 1`,
      [tournamentId, userId],
    ),
    pool.query<{ left: number }>(
      `SELECT COUNT(*)::int AS left FROM sngs
       WHERE parent_id = $1 AND status IN ('starting', 'running')
         AND round = (SELECT max(round) FROM sngs WHERE parent_id = $1)`,
      [tournamentId],
    ),
  ])
  return { myTableId: table?.id ?? null, tablesLeft: left }
}

export const sngRoutes: FastifyPluginAsync<SngRouteOpts> = async (fastify, { pool, onSngStarted, turnTimeoutMs = 45_000, streetTransitionMs = 1_000, showdownTransitionMs = 2_500, publishEvent, onRegisterTick, freePlay = false }) => {
  // Tournaments move on their own: start on time, seat each round, pay out.
  let ticking = false
  let pendingTick = false
  const tick = async () => {
    if (ticking) { pendingTick = true; return }
    ticking = true
    try {
      do {
        pendingTick = false
        await sng.tickTournaments(pool, {
          charge: !freePlay,
          onError: (err, tournamentId) => fastify.log.error({ err, tournamentId }, 'Tournament step failed'),
        })
        // Every game that should be running but has no room yet: tournament
        // tables just seated, and any launch cut short by a crash.
        for (const tableId of await sng.tablesToLaunch(pool)) {
          await launchRoom(pool, tableId, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, fastify.log, publishEvent)
        }
      } while (pendingTick)
    } catch (err) {
      fastify.log.error({ err }, 'Tournament tick failed')
    } finally {
      ticking = false
    }
  }
  onRegisterTick?.(() => { void tick() })
  const ticker = setInterval(() => { void tick() }, 5_000)
  ticker.unref()
  fastify.addHook('onClose', async () => { clearInterval(ticker) })

  // POST /api/sngs — create a table, or a tournament when `startsAt` is given.
  // Any authenticated player may create one; cancellation remains admin-only.
  fastify.post(
    '/api/sngs',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
    },
    async (request, reply) => {
      const userId = request.user!.id

      const { rows: [excluded] } = await pool.query<{ self_excluded_until: Date | null }>(
        `SELECT self_excluded_until FROM users WHERE id = $1`, [userId],
      )
      if (excluded?.self_excluded_until && excluded.self_excluded_until > new Date()) {
        return reply.status(403).send({ error: `Self-excluded until ${excluded.self_excluded_until.toISOString()}`, code: 'SELF_EXCLUDED' })
      }

      const body = (request.body ?? {}) as { buyInAtom?: unknown; addBots?: unknown; maxPlayers?: unknown; startsAt?: unknown }
      const startsAt = typeof body.startsAt === 'string' ? new Date(body.startsAt) : null
      // The same rule register() applies, checked first so nothing is created.
      const conflict = await sng.activeConflict(pool, userId, body.startsAt !== undefined ? 'tournament' : 'table')
      if (conflict) return reply.status(409).send({ error: conflict })
      if (body.startsAt !== undefined && (!startsAt || Number.isNaN(startsAt.getTime()))) {
        return reply.status(400).send({ error: 'startsAt must be an ISO date' })
      }
      if (startsAt && (body.addBots !== undefined || body.maxPlayers !== undefined)) {
        return reply.status(400).send({ error: 'A tournament takes only buyInAtom and startsAt' })
      }
      if (body.addBots !== undefined && typeof body.addBots !== 'boolean') {
        return reply.status(400).send({ error: 'addBots must be a boolean' })
      }
      if (body.maxPlayers !== undefined && (typeof body.maxPlayers !== 'number' || !Number.isInteger(body.maxPlayers) || body.maxPlayers < 2 || body.maxPlayers > 6)) {
        return reply.status(400).send({ error: 'maxPlayers must be an integer between 2 and 6' })
      }
      const maxPlayers = body.maxPlayers as number | undefined
      const addBots = body.addBots === true
      let buyInUatom = atomToUatom(body.buyInAtom)
      // Preserve the old API behavior for callers that have not yet sent the
      // picker value: use the configured default buy-in.
      if (body.buyInAtom === undefined) {
        const { rows } = await pool.query(`SELECT buyin_uatom FROM sng_templates WHERE active = true ORDER BY created_at DESC LIMIT 1`)
        buyInUatom = rows[0] ? BigInt(rows[0].buyin_uatom) : null
      }
      if (buyInUatom === null) {
        return reply.status(400).send({ error: 'Buy-in must be a non-negative ATOM amount with up to 6 decimals' })
      }
      if (addBots && buyInUatom !== 0n) {
        return reply.status(400).send({ error: 'Bots can only be added to a free table' })
      }
      const created = startsAt
        ? await sng.createTournament(pool, buyInUatom, startsAt)
        : await sng.createSngWithBuyIn(pool, buyInUatom, { allowBots: addBots, maxPlayers })
      publishEvent?.('poker:sng:created', { sngId: created.id })
      // Auto-register the creator. If that fails (a concurrent join, funds),
      // nobody is in the new game: cancel it rather than leave it listed.
      try {
        await sng.register(pool, created.id, userId)
      } catch (e) {
        await sng.cancelSng(pool, created.id).catch(() => {})
        if (e instanceof SngError) {
          return reply.status(e.code === 'INSUFFICIENT_BALANCE' ? 402 : 409).send({ error: e.message, code: e.code })
        }
        throw e
      }
      publishEvent?.('poker:sng:seat_filled', { sngId: created.id })
      if (addBots) publishEvent?.('poker:free-bots:fill', { sngId: created.id })
      const detail = await sng.getSng(pool, created.id)
      return reply.status(201).send(toSngInfo(detail, userId))
    },
  )

  // GET /api/sngs — list open tables (auth optional: unauthenticated gets public data)
  fastify.get(
    '/api/sngs',
    {
      config: {
        rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
      preHandler: [optionalAuthenticate],
    },
    async (request) => {
      const userId = request.user?.id ?? null
      const open = await sng.listOpenSngs(pool)
      if (!userId) {
        return open.map(s => toSngInfo(s, null))
      }
      // Authenticated: also include live tournaments the user is in.
      const { rows: mine } = await pool.query<{ id: string }>(
        `SELECT s.id FROM sngs s JOIN sng_registrations r ON r.sng_id = s.id
         WHERE s.starts_at IS NOT NULL AND s.status IN ('running', 'needs_review')
           AND r.user_id = $1 AND r.unregistered_at IS NULL
         ORDER BY s.starts_at`,
        [userId],
      )
      const live = await Promise.all(mine.map(async (m) => {
        const detail = await sng.getSng(pool, m.id)
        const info = toSngInfo(detail, userId)
        if (!info) return null
        return { ...info, ...(await tournamentProgress(pool, m.id, userId)) }
      }))
      return [...live.filter((x): x is NonNullable<typeof x> => x !== null), ...open.map(s => toSngInfo(s, userId))]
    },
  )

  // GET /api/sngs/:id — table detail
  fastify.get(
    '/api/sngs/:id',
    {
      config: {
        rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
      preHandler: [authenticate],
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const detail = await sng.getSng(pool, id)
      if (!detail) return reply.status(404).send({ error: 'Not found' })
      const info = toSngInfo(detail, request.user!.id)!
      if (!detail.starts_at) return info
      return { ...info, ...(await tournamentProgress(pool, id, request.user!.id)) }
    },
  )

  // GET /api/sngs/:id/hand-history — full unredacted event log for a finished
  // table so participants can verify provably-fair deals with verifyDeal().
  fastify.get(
    '/api/sngs/:id/hand-history',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id
      const detail = await sng.getSng(pool, id)
      if (!detail) return reply.status(404).send({ error: 'Not found' })
      if (detail.status !== 'finished') {
        return reply.status(409).send({ error: 'Hand history is only available after the game finishes' })
      }
      const participated = detail.registrations.some(r => r.user_id === userId && !r.unregistered_at)
      if (!participated) {
        return reply.status(403).send({ error: 'Only participants may access hand history' })
      }
      const { rows: [row] } = await pool.query<{
        table_id: string
        sng_id: string
        event_log: unknown
        placements: unknown
      }>(
        `SELECT table_id, sng_id, event_log, placements
         FROM hand_histories
         WHERE table_id = $1 OR sng_id = $1
         LIMIT 1`,
        [id],
      )
      if (!row) return reply.status(404).send({ error: 'Hand history not found' })
      return {
        tableId: row.table_id,
        sngId: row.sng_id,
        placements: row.placements,
        events: row.event_log,
      }
    },
  )

  // POST /api/sngs/:id/register
  fastify.post(
    '/api/sngs/:id/register',
    {
      config: {
        rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
      preHandler: [authenticate],
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id

      const { rows: [excluded] } = await pool.query<{ self_excluded_until: Date | null }>(
        `SELECT self_excluded_until FROM users WHERE id = $1`, [userId]
      )
      if (excluded?.self_excluded_until && excluded.self_excluded_until > new Date()) {
        return reply.status(403).send({ error: `Self-excluded until ${excluded.self_excluded_until.toISOString()}`, code: 'SELF_EXCLUDED' })
      }

      try {
        const result = await sng.register(pool, id, userId, { skipBalanceCheck: freePlay })

        publishEvent?.('poker:sng:seat_filled', { sngId: id })

        // When the last seat fills, assignSeats + create the room atomically from
        // the API's perspective.  Without this the SNG stays in 'starting' forever
        // with no room to join — the bug that was caught during end-to-end testing.
        if (result.started) {
          await launchRoom(pool, id, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, request.log, publishEvent)
        }

        return JSON.parse(JSON.stringify(result, (_, v) => typeof v === 'bigint' ? v.toString() : v))
      } catch (e) {
        if (e instanceof SngError) {
          const status = e.code === 'INSUFFICIENT_BALANCE' ? 402 : 409
          return reply.status(status).send({ error: e.message, code: e.code })
        }
        throw e
      }
    },
  )

  // DELETE /api/sngs/:id/register — unregister self from a waiting table
  fastify.delete(
    '/api/sngs/:id/register',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id
      try {
        await sng.unregister(pool, id, userId)
        return { ok: true }
      } catch (e) {
        if (e instanceof SngError) return reply.status(409).send({ error: e.message, code: e.code })
        throw e
      }
    },
  )

  // DELETE /api/sngs/:id — cancel a registering SNG (admin only)
  fastify.delete(
    '/api/sngs/:id',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
    },
    async (_request, reply) => reply.status(403).send({ error: 'Admin only' }),
  )
}

/**
 * Start a game whose seats are full: seat the players, record the room, and
 * hand it to the gateway. Safe to call again for the same game at any point.
 *
 * The room_registry row is the commitment. Once it exists the gateway starts
 * the room even if this call never reaches it (it is restarting, say): it
 * picks up recorded rooms it isn't running every few seconds. So a failure
 * here is retried, never turned into a paused game.
 */
async function launchRoom(
  pool: Pool,
  sngId: string,
  onSngStarted: OnSngStarted | undefined,
  turnTimeoutMs: number,
  streetTransitionMs: number,
  showdownTransitionMs: number,
  log: { warn(obj: object, msg?: string): void; info(obj: object, msg?: string): void },
  publishEvent?: (channel: string, data: object) => void,
): Promise<void> {
  // tableId === sngId: one room per game
  const tableId = sngId
  try {
    const seats = await sng.assignSeats(pool, sngId)
    const detail = await sng.getSng(pool, sngId)
    if (!detail) throw new Error(`SNG ${sngId} not found after assignSeats`)
    const { template } = detail

    const config: RoomTableConfig = {
      sngId,
      seats: seats.map(s => ({
        seatIndex: s.seat_index!,
        userId: s.user_id,
        startingChips: template.starting_chips,
      })),
      blindStructure: template.blind_structure.map(b => ({
        level: b.level,
        smallBlind: b.smallBlind,
        bigBlind: b.bigBlind,
        ante: b.ante,
        durationMs: b.durationMs,
      })),
      // Random button seat so no player is structurally always BB on hand 1
      buttonSeat: Math.floor(Math.random() * seats.length),
      turnTimeoutMs,
      streetTransitionMs,
      showdownTransitionMs,
    }

    // A repeated launch keeps the first config, so every copy of the room agrees.
    const { created, config: stored } = await sng.registerRoom(pool, tableId, sngId, config)
    if (created) publishEvent?.('poker:sng:started', { sngId })
    await onSngStarted?.(tableId, sngId, stored as RoomTableConfig)
    log.info({ sngId, tableId }, 'SNG launched: room created')
  } catch (err) {
    log.warn({ err, sngId }, 'Launch not finished; it is retried until the room runs')
  }
}
