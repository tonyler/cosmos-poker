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

export interface SngRouteOpts {
  pool: Pool
  /** If present, called after assignSeats when an SNG transitions to 'running'. */
  onSngStarted?: OnSngStarted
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
    myFinishPlace: registrations.find(r => r.user_id === userId && !r.unregistered_at)?.finish_place ?? null,
    myPayoutUatom: String(registrations.find(r => r.user_id === userId && !r.unregistered_at)?.payout_uatom ?? 0n),
    startsAt: detail.starts_at,
    parentId: detail.parent_id,
    template: {
      buyin_uatom: String(template.buyin_uatom),
      fee_uatom: String(template.fee_uatom),
    },
  }
}

export const sngRoutes: FastifyPluginAsync<SngRouteOpts> = async (fastify, { pool, onSngStarted, turnTimeoutMs = 30_000, streetTransitionMs = 1_000, showdownTransitionMs = 2_500, publishEvent, adminTelegramId, freePlay = false }) => {
  const isAdmin = (telegramId: number): boolean =>
    adminTelegramId !== undefined && String(telegramId) === adminTelegramId

  // Tournaments move on their own: start on time, seat each round, pay out.
  let ticking = false
  const tick = async () => {
    if (ticking) return
    ticking = true
    try {
      const ready = await sng.tickTournaments(pool, {
        charge: !freePlay,
        onError: (err, tournamentId) => fastify.log.error({ err, tournamentId }, 'Tournament step failed'),
      })
      for (const tableId of ready) {
        await launchRoom(pool, tableId, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, fastify.log, publishEvent)
      }
    } catch (err) {
      fastify.log.error({ err }, 'Tournament tick failed')
    } finally {
      ticking = false
    }
  }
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
      // One active table per user: block only if there's an actually-running room
      // (sngs.status='running' with no live room_registry entry doesn't count)
      const { rows: active } = await pool.query(
        `SELECT 1 FROM sng_registrations r
         JOIN sngs s ON s.id = r.sng_id
         WHERE r.user_id = $1
           AND r.unregistered_at IS NULL
           AND (
             -- Open lobby: still filling seats (a tournament never blocks a table)
             (s.status = 'registering' AND s.starts_at IS NULL)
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
      if (active.length > 0 && body.startsAt === undefined) {
        return reply.status(409).send({ error: 'You already have an active table' })
      }

      const startsAt = typeof body.startsAt === 'string' ? new Date(body.startsAt) : null
      if (startsAt) {
        const conflict = await sng.activeConflict(pool, userId, 'tournament')
        if (conflict) return reply.status(409).send({ error: conflict })
      }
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
      // Auto-register the creator so the 409 check blocks duplicate tables
      await sng.register(pool, created.id, userId)
      publishEvent?.('poker:sng:seat_filled', { sngId: created.id })
      if (addBots) publishEvent?.('poker:free-bots:fill', { sngId: created.id })
      const detail = await sng.getSng(pool, created.id)
      return reply.status(201).send(toSngInfo(detail, userId))
    },
  )

  // GET /api/sngs — list open tables
  fastify.get(
    '/api/sngs',
    {
      config: {
        rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
      preHandler: [authenticate],
    },
    async (request) => {
      const userId = request.user!.id
      // Tournaments you're in stay on the list until they end.
      const { rows: mine } = await pool.query<{ id: string }>(
        `SELECT s.id FROM sngs s JOIN sng_registrations r ON r.sng_id = s.id
         WHERE s.starts_at IS NOT NULL AND s.status IN ('running', 'needs_review')
           AND r.user_id = $1 AND r.unregistered_at IS NULL
         ORDER BY s.starts_at`,
        [userId],
      )
      const live = await Promise.all(mine.map(m => sng.getSng(pool, m.id)))
      const open = await sng.listOpenSngs(pool)
      return [...live, ...open].map(s => toSngInfo(s, userId))
    },
  )

  // GET /api/sngs/:id — table detail
  fastify.get(
    '/api/sngs/:id',
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const detail = await sng.getSng(pool, id)
      if (!detail) return reply.status(404).send({ error: 'Not found' })
      const info = toSngInfo(detail, request.user!.id)!
      if (!detail.starts_at) return info
      // In a tournament, the table this player is at right now, if any.
      const { rows: [table] } = await pool.query<{ id: string }>(
        `SELECT s.id FROM sngs s JOIN sng_registrations r ON r.sng_id = s.id
         WHERE s.parent_id = $1 AND s.status IN ('starting', 'running')
           AND r.user_id = $2 AND r.finish_place IS NULL
         LIMIT 1`,
        [id, request.user!.id],
      )
      // Tables still playing in the current round.
      const { rows: [{ left }] } = await pool.query<{ left: number }>(
        `SELECT COUNT(*)::int AS left FROM sngs
         WHERE parent_id = $1 AND status IN ('starting', 'running')
           AND round = (SELECT max(round) FROM sngs WHERE parent_id = $1)`,
        [id],
      )
      return { ...info, myTableId: table?.id ?? null, tablesLeft: left }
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
 * Called after the last registration fills a table.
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
    // tableId === sngId: one room per game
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
