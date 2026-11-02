import type { FastifyPluginAsync } from 'fastify'
import type { Pool } from 'pg'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'
import * as sng from '@poker/sng'
import { SngError } from '@poker/sng'
import { notify } from '@poker/ledger'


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

export type OnTournamentStarted = (
  sngId: string,
  tables: { tableId: string; config: RoomTableConfig }[],
  maxPerTable: number,
) => Promise<void>

export interface SngRouteOpts {
  pool: Pool
  /** If present, called after assignSeats when an SNG transitions to 'running'. */
  onSngStarted?: OnSngStarted
  /** If present, called when an MTT fills and needs multiple rooms created. */
  onTournamentStarted?: OnTournamentStarted
  /** Turn timeout forwarded to the table engine (ms). Default: 30 000. */
  turnTimeoutMs?: number
  streetTransitionMs?: number
  showdownTransitionMs?: number
  /** Optional pub/sub event publisher. Called on seat fills and game start. */
  publishEvent?: (channel: string, data: object) => void
  /** Telegram user id of the operator; if set, POST /api/sngs is admin-only. */
  adminTelegramId?: string
  /** Skip balance checks — lets anyone register without a deposit. For testing only. */
  freePlay?: boolean
}

function atomToUatom(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const uatom = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  return uatom <= 9_000_000_000_000_000_000n ? uatom : null
}

function toSngInfo(detail: Awaited<ReturnType<typeof sng.getSng>>, userId: string) {
  if (!detail) return null
  const { template, registrations, registrant_count } = detail
  return {
    id: detail.id,
    buyIn: String(template.buyin_uatom),
    fee: String(template.fee_uatom),
    prize_pool_uatom: String(detail.prize_pool_uatom),
    botsEnabled: detail.allow_bots,
    maxPlayers: template.max_players,
    registeredCount: registrant_count,
    // DB uses 'registering'; client calls it 'open'
    status: detail.status === 'registering' ? 'open' : detail.status,
    myRegistered: registrations.some(r => r.user_id === userId && !r.unregistered_at),
    myCheckedIn: registrations.some(r => r.user_id === userId && !r.unregistered_at && r.checked_in_at),
    myFinishPlace: registrations.find(r => r.user_id === userId && !r.unregistered_at)?.finish_place ?? null,
    myPayoutUatom: String(registrations.find(r => r.user_id === userId && !r.unregistered_at)?.payout_uatom ?? 0n),
    tournamentType: detail.tournament_type,
    maxPerTable: template.max_per_table,
    tableCount: Math.ceil(template.max_players / template.max_per_table),
    scheduledStartAt: detail.scheduled_start_at ?? null,
    checkinOpensAt: detail.checkin_opens_at ?? null,
    checkinClosesAt: detail.checkin_closes_at ?? null,
    registrationClosesAt: detail.registration_closes_at ?? null,
    organizerUserId: detail.organizer_user_id ?? null,
    template: {
      buyin_uatom: String(template.buyin_uatom),
      fee_uatom: String(template.fee_uatom),
    },
  }
}

type TournamentProgress = 'playing' | 'advanced_waiting' | 'eliminated' | 'finished' | 'waiting'

/** Resolve only the requesting player's event state. Table play remains owned
 * by the SNG engine; this is UI orchestration for the parent tournament. */
async function getTournamentProgress(pool: Pool, tournamentId: string, userId: string, eventStatus: string): Promise<TournamentProgress> {
  if (eventStatus === 'finished') return 'finished'
  const { rows: [latest] } = await pool.query<{
    child_status: string
    finish_place: number | null
    advance_count: number
  }>(
    `SELECT child.status AS child_status, r.finish_place, p.advance_count
     FROM tournament_phase_tables pt
     JOIN tournament_phases p ON p.id = pt.phase_id
     JOIN sngs child ON child.id = pt.child_sng_id
     JOIN sng_registrations r ON r.sng_id = child.id
     WHERE p.tournament_id = $1 AND r.user_id = $2
     ORDER BY p.phase_index DESC LIMIT 1`,
    [tournamentId, userId],
  )
  if (!latest) return 'waiting'
  if (latest.child_status === 'running') return 'playing'
  if (latest.child_status === 'finished' && latest.finish_place !== null) {
    if (latest.advance_count === 0 || latest.finish_place > latest.advance_count) return 'eliminated'
    return 'advanced_waiting'
  }
  return 'waiting'
}

export const sngRoutes: FastifyPluginAsync<SngRouteOpts> = async (fastify, { pool, onSngStarted, onTournamentStarted, turnTimeoutMs = 30_000, streetTransitionMs = 1_000, showdownTransitionMs = 2_500, publishEvent, adminTelegramId, freePlay = false }) => {
  const isAdmin = (telegramId: number): boolean =>
    adminTelegramId !== undefined && String(telegramId) === adminTelegramId

  // The event scheduler only creates normal child rooms; it never moves a
  // player between a live table. Running it here keeps schedule decisions in
  // the same deployment that owns registrations and money.
  let schedulerBusy = false
  const processEvents = async () => {
    if (schedulerBusy) return
    schedulerBusy = true
    try {
      const launches = await sng.processScheduledTournaments(pool)
      for (const { childSngId } of launches) {
        await launchRoom(pool, childSngId, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, fastify.log, publishEvent)
      }
    } catch (err) {
      fastify.log.error({ err }, 'Scheduled tournament processing failed')
    } finally {
      schedulerBusy = false
    }
  }
  const scheduler = setInterval(() => { void processEvents() }, 15_000)
  fastify.addHook('onClose', async () => { clearInterval(scheduler) })
  void processEvents()

  // POST /api/sngs — create a new SNG from the default template.
  // Any authenticated player may create a table; cancellation remains admin-only.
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

      // One active table per user: block only if there's an actually-running room
      // (sngs.status='running' with no live room_registry entry doesn't count)
      const { rows: active } = await pool.query(
        `SELECT 1 FROM sng_registrations r
         JOIN sngs s ON s.id = r.sng_id
         WHERE r.user_id = $1
           AND r.unregistered_at IS NULL
           AND (
             -- Open lobby: still filling seats
             s.status = 'registering'
             -- Starting/running: only block if a live room actually exists
             OR (s.status = 'starting' AND EXISTS (
               SELECT 1 FROM room_registry rr
               WHERE rr.sng_id = s.id::text AND rr.status = 'running'
             ))
             OR (s.status = 'running' AND r.finish_place IS NULL AND EXISTS (
               SELECT 1 FROM room_registry rr
               WHERE rr.sng_id = s.id::text AND rr.status = 'running'
             ))
           )
         LIMIT 1`,
        [userId],
      )
      if (active.length > 0) {
        return reply.status(409).send({ error: 'You already have an active table' })
      }

      const body = (request.body ?? {}) as { buyInAtom?: unknown; addBots?: unknown; maxPlayers?: unknown }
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
      const created = await sng.createSngWithBuyIn(pool, buyInUatom, { allowBots: addBots, maxPlayers })
      publishEvent?.('poker:sng:created', { sngId: created.id })
      // Auto-register the creator so the 409 check blocks duplicate tables
      await sng.register(pool, created.id, userId)
      publishEvent?.('poker:sng:seat_filled', { sngId: created.id })
      if (addBots) publishEvent?.('poker:free-bots:fill', { sngId: created.id })
      const detail = await sng.getSng(pool, created.id)
      return reply.status(201).send(toSngInfo(detail, userId))
    },
  )

  // POST /api/sngs/tournament — create a scheduled, organizer-configured event.
  fastify.post('/api/sngs/tournament', { preHandler: [authenticate], config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } } },
    async (request, reply) => {
      const userId = request.user!.id
      // Self-exclusion check
      const { rows: [excluded] } = await pool.query<{ self_excluded_until: Date | null }>(
        `SELECT self_excluded_until FROM users WHERE id = $1`, [userId],
      )
      if (excluded?.self_excluded_until && excluded.self_excluded_until > new Date()) {
        return reply.status(403).send({ error: `Self-excluded until ${excluded.self_excluded_until.toISOString()}`, code: 'SELF_EXCLUDED' })
      }

      const body = (request.body ?? {}) as { buyInAtom?: unknown; maxPlayers?: unknown; scheduledStartAt?: unknown; registrationClosesAt?: unknown; checkinOpensAt?: unknown; checkinClosesAt?: unknown; phases?: unknown; payoutStructure?: unknown }
      const maxPlayers = typeof body.maxPlayers === 'number' ? body.maxPlayers : null
      if (maxPlayers === null || !Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 60) {
        return reply.status(400).send({ error: 'maxPlayers must be an integer between 2 and 60' })
      }
      const scheduledStartAt = typeof body.scheduledStartAt === 'string' ? new Date(body.scheduledStartAt) : null
      const registrationClosesAt = typeof body.registrationClosesAt === 'string' ? new Date(body.registrationClosesAt) : null
      const checkinOpensAt = typeof body.checkinOpensAt === 'string' ? new Date(body.checkinOpensAt) : null
      const checkinClosesAt = typeof body.checkinClosesAt === 'string' ? new Date(body.checkinClosesAt) : null
      if (!scheduledStartAt || !registrationClosesAt || !checkinOpensAt || !checkinClosesAt || [scheduledStartAt, registrationClosesAt, checkinOpensAt, checkinClosesAt].some(d => Number.isNaN(d.getTime()))) {
        return reply.status(400).send({ error: 'registrationClosesAt, checkinOpensAt, checkinClosesAt, and scheduledStartAt must be valid ISO dates' })
      }
      const phases = Array.isArray(body.phases) ? body.phases.map((p: any) => ({
        maxPlayersPerTable: p?.maxPlayersPerTable,
        advanceCount: p?.advanceCount,
        startsAt: typeof p?.startsAt === 'string' ? new Date(p.startsAt) : null,
        breakAfterMs: p?.breakAfterMs ?? 0,
      })) : []
      // Table seating is the only tournament setting organizers need. Build
      // every qualifying round here, rather than trusting an older client to
      // describe a final-table layout that may not fit the field.
      const maxPerTable = phases[0]?.maxPlayersPerTable ?? 6
      if (!Number.isInteger(maxPerTable) || maxPerTable < 2 || maxPerTable > 6) {
        return reply.status(400).send({ error: 'Choose between 2 and 6 players per table' })
      }
      const automaticPhases: { maxPlayersPerTable: number; advanceCount: number; breakAfterMs: number }[] = []
      let possiblePlayers = maxPlayers ?? 0
      while (possiblePlayers > maxPerTable) {
        automaticPhases.push({ maxPlayersPerTable: maxPerTable, advanceCount: 1, breakAfterMs: 0 })
        possiblePlayers = Math.ceil(possiblePlayers / maxPerTable)
      }
      automaticPhases.push({ maxPlayersPerTable: maxPerTable, advanceCount: 0, breakAfterMs: 0 })

      let buyInUatom = atomToUatom(body.buyInAtom)
      if (body.buyInAtom === undefined) {
        const { rows } = await pool.query(`SELECT buyin_uatom FROM sng_templates WHERE active = true ORDER BY created_at DESC LIMIT 1`)
        buyInUatom = rows[0] ? BigInt(rows[0].buyin_uatom) : 0n
      }
      if (buyInUatom === null) {
        return reply.status(400).send({ error: 'Buy-in must be a non-negative ATOM amount with up to 6 decimals' })
      }

      // Clone the active table rules; the organizer supplies the event shape.
      const { rows: [activeTemplate] } = await pool.query(
        `SELECT * FROM sng_templates WHERE active = true ORDER BY created_at DESC LIMIT 1`,
      )
      if (!activeTemplate) return reply.status(400).send({ error: 'No active template configured' })

      const payoutStructure = Array.isArray(body.payoutStructure) ? body.payoutStructure : activeTemplate.payout_structure
      const created = await sng.createScheduledTournament(pool, {
        name: `MTT ${maxPlayers}-player`,
        buyin_uatom: buyInUatom,
        fee_uatom: 0n,
        max_players: maxPlayers,
        max_per_table: maxPerTable,
        starting_chips: activeTemplate.starting_chips,
        blind_structure: activeTemplate.blind_structure,
        payout_structure: payoutStructure,
        active: false,
        organizerUserId: userId,
        scheduledStartAt,
        registrationClosesAt,
        checkinOpensAt,
        checkinClosesAt,
        phases: automaticPhases,
      })
      publishEvent?.('poker:sng:created', { sngId: created.id, tournamentType: 'event' })
      // Auto-register the creator
      await sng.register(pool, created.id, userId, { skipBalanceCheck: freePlay })
      publishEvent?.('poker:sng:seat_filled', { sngId: created.id })
      const detail = await sng.getSng(pool, created.id)
      return reply.status(201).send(toSngInfo(detail, userId))
    },
  )

  // GET /api/sngs — list open tournaments
  fastify.get(
    '/api/sngs',
    {
      config: {
        rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
      preHandler: [authenticate],
    },
    async (request) => {
      const sngs = await sng.listOpenSngs(pool)
      return sngs.map(s => toSngInfo(s, request.user!.id))
    },
  )

  // GET /api/sngs/:id — tournament detail
  fastify.get(
    '/api/sngs/:id',
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const detail = await sng.getSng(pool, id)
      if (!detail) return reply.status(404).send({ error: 'Not found' })
      const info = toSngInfo(detail, request.user!.id)
      if (detail.tournament_type === 'event') {
        return { ...info, tournamentProgress: await getTournamentProgress(pool, id, request.user!.id, detail.status) }
      }
      return info
    },
  )

  // Resolve a checked-in event participant's current ordinary table.
  fastify.get('/api/sngs/:id/play', { preHandler: [authenticate] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const { rows } = await pool.query<{ table_id: string }>(
      `SELECT child.id AS table_id
       FROM sngs child JOIN sng_registrations r ON r.sng_id = child.id
       WHERE child.parent_tournament_id = $1 AND child.status = 'running' AND r.user_id = $2
       ORDER BY child.phase_index DESC LIMIT 1`, [id, request.user!.id],
    )
    if (!rows[0]) return reply.status(404).send({ error: 'No active table yet' })
    return { tableId: rows[0].table_id }
  })

  // GET /api/sngs/:id/tables — list physical tables for an MTT
  fastify.get('/api/sngs/:id/tables', { preHandler: [authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const { rows } = await pool.query(
        `SELECT pt.child_sng_id AS id, p.phase_index * 1000 + pt.table_index AS table_index,
                child.status, pt.created_at, NULL::timestamptz AS merged_at,
                COUNT(r.id) FILTER (WHERE r.unregistered_at IS NULL)::int AS player_count
         FROM tournament_phase_tables pt
         JOIN tournament_phases p ON p.id = pt.phase_id
         JOIN sngs child ON child.id = pt.child_sng_id
         LEFT JOIN sng_registrations r ON r.sng_id = child.id
         WHERE p.tournament_id = $1
         GROUP BY pt.id, p.phase_index, child.status
         ORDER BY p.phase_index, pt.table_index`,
        [id],
      )
      if (rows.length === 0) {
        // Not an MTT or not found — check if SNG exists
        const { rows: [s] } = await pool.query(`SELECT id FROM sngs WHERE id = $1`, [id])
        if (!s) return reply.status(404).send({ error: 'Not found' })
      }
      return rows.map(r => ({
        tableId: r.id,
        tableIndex: r.table_index,
        status: r.status,
        playerCount: r.player_count,
        createdAt: r.created_at,
        mergedAt: r.merged_at,
      }))
    },
  )

  // GET /api/sngs/:id/lobby — full lobby state for an MTT
  fastify.get('/api/sngs/:id/lobby', { preHandler: [authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const detail = await sng.getSng(pool, id)
      if (!detail) return reply.status(404).send({ error: 'Not found' })

      // Checked-in field for an event; normal SNGs retain their registration count.
      const { rows: [{ remaining }] } = await pool.query<{ remaining: string }>(
        `SELECT COUNT(*)::text AS remaining
         FROM sng_registrations r
         WHERE r.sng_id = $1 AND r.unregistered_at IS NULL
           AND (NOT EXISTS (SELECT 1 FROM sngs e WHERE e.id = r.sng_id AND e.tournament_type = 'event')
                OR r.checked_in_at IS NOT NULL)`,
        [id],
      )

      // Table summaries for scheduled events.
      let tables: object[] = []
      if (detail.tournament_type === 'event') {
        const { rows } = await pool.query(
          `SELECT pt.child_sng_id AS id, p.phase_index * 1000 + pt.table_index AS table_index, child.status,
                  COUNT(r.id) FILTER (WHERE r.unregistered_at IS NULL)::int AS player_count
           FROM tournament_phase_tables pt JOIN tournament_phases p ON p.id = pt.phase_id
           JOIN sngs child ON child.id = pt.child_sng_id
           LEFT JOIN sng_registrations r ON r.sng_id = child.id
           WHERE p.tournament_id = $1 GROUP BY pt.id, p.phase_index, child.status ORDER BY p.phase_index, pt.table_index`,
          [id],
        )
        tables = rows.map(r => ({
          tableId: r.id,
          tableIndex: r.table_index,
          status: r.status,
          playerCount: r.player_count,
        }))
      }

      return {
        ...toSngInfo(detail, request.user!.id),
        remainingPlayers: Number(remaining),
        currentBlindLevel: detail.current_blind_level,
        blindLevelStartedAt: detail.blind_level_started_at,
        payoutStructure: detail.template.payout_structure,
        tables,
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
          const detail = await sng.getSng(pool, id)
          if (detail?.tournament_type !== 'event') {
            await launchRoom(pool, id, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, request.log, publishEvent)
          }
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

  // POST /api/sngs/:id/checkin — only available during the event's explicit window.
  fastify.post('/api/sngs/:id/checkin', { preHandler: [authenticate] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      await sng.checkIn(pool, id, request.user!.id)
      return { ok: true }
    } catch (err) {
      if (err instanceof SngError) return reply.status(409).send({ error: err.message, code: err.code })
      throw err
    }
  })

  // DELETE /api/sngs/:id/register — unregister self from a waiting table
  fastify.delete(
    '/api/sngs/:id/register',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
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
    async (request, reply) => {
      if (!isAdmin(request.user!.telegramId)) {
        return reply.status(403).send({ error: 'Admin only' })
      }
      const { id } = request.params as { id: string }
      try {
        await sng.cancelSng(pool, id)
        return { ok: true }
      } catch (e) {
        if (e instanceof SngError) {
          return reply.status(409).send({ error: e.message, code: e.code })
        }
        throw e
      }
    },
  )

  // POST /api/sngs/:id/unregister
  fastify.post(
    '/api/sngs/:id/unregister',
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const userId = request.user!.id
      try {
        await sng.unregister(pool, id, userId)
        return { ok: true }
      } catch (e) {
        if (e instanceof SngError) {
          return reply.status(409).send({ error: e.message, code: e.code })
        }
        throw e
      }
    },
  )
}

import { TournamentCoordinator } from '@poker/tournament'

// ponytail: 3 attempts, exponential backoff — covers the gateway-restarting window
async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3, baseMs = 500): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < maxAttempts; i++) {
    try { return await fn() } catch (err) {
      lastErr = err
      if (i < maxAttempts - 1) await new Promise(r => setTimeout(r, baseMs * (i + 1)))
    }
  }
  throw lastErr
}

/**
 * Called after the last registration fills a tournament.
 * 1. assignSeats → transitions SNG to 'running'
 * 2. Persists room_registry row with full TableConfig (crash-recovery anchor)
 * 3. Retries the gateway call up to 3 times (gateway may be restarting)
 * 4. On final failure: SNG → 'needs_review', notifier fired, no auto-refund
 */
async function launchRoom(
  pool: Pool,
  sngId: string,
  onSngStarted: OnSngStarted | undefined,
  turnTimeoutMs: number,
  streetTransitionMs: number,
  showdownTransitionMs: number,
  log: { error(obj: object, msg?: string): void; info(obj: object, msg?: string): void },
  publishEvent?: (channel: string, data: object) => void,
): Promise<void> {
  try {
    const seats = await sng.assignSeats(pool, sngId)
    const detail = await sng.getSng(pool, sngId)
    if (!detail) throw new Error(`SNG ${sngId} not found after assignSeats`)

    const { template } = detail
    // tableId === sngId: one room per tournament (simple 1-to-1 mapping)
    const tableId = sngId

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

    // Persist the room registry row BEFORE creating the in-memory room.
    // This is the crash-recovery anchor: if the process dies between
    // room creation and first snapshot, recoverRooms() can still see
    // the intent and move to needs_review.
    await sng.registerRoom(pool, tableId, sngId, config)

    if (onSngStarted) {
      await withRetry(async () => { await onSngStarted!(tableId, sngId, config) })
    }

    publishEvent?.('poker:sng:started', { sngId })

    log.info({ sngId, tableId }, 'SNG launched: room created')
  } catch (err) {
    // Registration succeeded; the gateway call failed after all retries.
    // Do NOT auto-refund — seats may already be assigned; a human decides.
    log.error({ err, sngId }, 'launchRoom failed — moving SNG to needs_review')
    await pool.query(`UPDATE sngs SET status = 'needs_review' WHERE id = $1`, [sngId]).catch(() => {})
    await sng.failRoom(pool, sngId).catch(() => {})
    await notify({ sngId, reason: 'launchRoom failed after all retries' })
  }
}

function pickMttPayouts(maxPlayers: number): sng.PayoutSpec[] {
  if (maxPlayers <= 12) return sng.MTT_PAYOUTS_12
  if (maxPlayers <= 18) return sng.MTT_PAYOUTS_18
  if (maxPlayers <= 30) return sng.MTT_PAYOUTS_30
  return sng.MTT_PAYOUTS_60
}

async function launchTournament(
  pool: Pool,
  sngId: string,
  onTournamentStarted: OnTournamentStarted | undefined,
  turnTimeoutMs: number,
  streetTransitionMs: number,
  showdownTransitionMs: number,
  log: { error(obj: object, msg?: string): void; info(obj: object, msg?: string): void },
  publishEvent?: (channel: string, data: object) => void,
): Promise<void> {
  try {
    const detail = await sng.getSng(pool, sngId)
    if (!detail) throw new Error(`SNG ${sngId} not found`)

    const { template } = detail
    const activeRegs = detail.registrations.filter(r => !r.unregistered_at)

    const coordinator = new TournamentCoordinator(pool)
    const tableConfigs = await coordinator.startTournament(
      sngId,
      activeRegs.map(r => ({ userId: r.user_id })),
      template.max_per_table,
      template.starting_chips,
    )

    const blindStructure = template.blind_structure.map(b => ({
      level: b.level,
      smallBlind: b.smallBlind,
      bigBlind: b.bigBlind,
      ante: b.ante,
      durationMs: b.durationMs,
    }))

    const tables: { tableId: string; config: RoomTableConfig }[] = []
    for (const tc of tableConfigs) {
      const config: RoomTableConfig = {
        sngId,
        seats: tc.seats.map(s => ({
          seatIndex: s.seatIndex,
          userId: s.userId,
          startingChips: s.chips,
        })),
        blindStructure,
        buttonSeat: Math.floor(Math.random() * tc.seats.length),
        turnTimeoutMs,
        streetTransitionMs,
        showdownTransitionMs,
      }
      // Persist room_registry row for crash recovery (one row per physical table)
      await sng.registerRoom(pool, tc.tableId, sngId, config, 'phase')
      tables.push({ tableId: tc.tableId, config })
    }

    // Transition SNG to running
    await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1`, [sngId])

    if (onTournamentStarted) {
      await withRetry(async () => { await onTournamentStarted!(sngId, tables, template.max_per_table) })
    }

    publishEvent?.('poker:sng:started', { sngId, tournamentType: 'mtt', tableCount: tables.length })
    log.info({ sngId, tableCount: tables.length }, 'MTT launched: rooms created')
  } catch (err) {
    log.error({ err, sngId }, 'launchTournament failed — moving SNG to needs_review')
    await pool.query(`UPDATE sngs SET status = 'needs_review' WHERE id = $1`, [sngId]).catch(() => {})
    await sng.failRoom(pool, sngId).catch(() => {})
    await notify({ sngId, reason: 'launchTournament failed after all retries' })
  }
}
