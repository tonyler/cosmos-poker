import { hasPendingTicket, issueTicket, walletReady } from '../wallet.js'
import type { WalletPolicy } from '@poker/chain'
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
  depositAddress: string
  /** If present, called after assignSeats when an SNG transitions to 'running'. */
  onSngStarted?: OnSngStarted
  /** Turn timeout forwarded to the table engine (ms). */
  turnTimeoutMs?: number
  streetTransitionMs?: number
  showdownTransitionMs?: number
  /** Optional pub/sub event publisher. Called on seat fills and game start. */
  publishEvent?: (channel: string, data: object) => void
  /** Skip balance checks: lets anyone register without a deposit. For testing only. */
  freePlay?: boolean
  /** Only the dedicated wallet escrow can accept paid entries. */
  wallet?: WalletPolicy
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function atomToUatom(value: unknown): bigint | null {
  if (typeof value !== 'string' || value.length > 24 || !/^\d+(?:\.\d{1,6})?$/.test(value)) return null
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
    maxPlayers: template.max_players,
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
    template: {
      buyin_uatom: String(template.buyin_uatom),
      fee_uatom: String(template.fee_uatom),
    },
  }
}

export const sngRoutes: FastifyPluginAsync<SngRouteOpts> = async (fastify, {
  pool, wallet, onSngStarted,
  turnTimeoutMs = 45_000, streetTransitionMs = 1_000, showdownTransitionMs = 2_500,
  publishEvent, freePlay = false,
}) => {
  // Periodic check: launch any tables that filled but have no room yet
  // (e.g. after a crash). No tournament tick needed anymore.
  const launchPending = async () => {
    for (const tableId of await sng.tablesToLaunch(pool)) {
      await launchRoom(pool, tableId, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, fastify.log, publishEvent)
    }
  }
  const ticker = setInterval(() => { void launchPending().catch(err => fastify.log.error({ err }, 'launchPending failed')) }, 5_000)
  ticker.unref()
  fastify.addHook('onClose', async () => { clearInterval(ticker) })

  // POST /api/sngs: create a Sit & Go table.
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

      const conflict = await sng.activeConflict(pool, userId)
      if (conflict) return reply.status(409).send({ error: conflict })

      if (buyInUatom > 0n && !await walletReady(pool,wallet)) {
        return reply.status(503).send({ error: 'Paid games unavailable', code: 'WALLET_CLOSED' })
      }
      if (buyInUatom > 0n && await hasPendingTicket(pool, userId)) {
        return reply.status(409).send({
          error: 'Another paid entry is awaiting confirmation. Do not send twice.',
          code: 'PENDING_WALLET_TICKET',
        })
      }
      const created = await sng.createSngWithBuyIn(pool, buyInUatom, {
        allowBots: addBots, maxPlayers, walletCreator: buyInUatom > 0n ? userId : undefined,
      })
      publishEvent?.('poker:sng:created', { sngId: created.id })

      if (buyInUatom === 0n) {
        try {
          const result = await sng.register(pool, created.id, userId, { skipBalanceCheck: freePlay })
          publishEvent?.('poker:sng:seat_filled', { sngId: created.id })
          if (addBots) publishEvent?.('poker:free-bots:fill', { sngId: created.id })
          if (result.started) {
            await launchRoom(pool, created.id, onSngStarted, turnTimeoutMs, streetTransitionMs, showdownTransitionMs, request.log, publishEvent)
          }
        } catch (e) {
          await sng.cancelSng(pool, created.id).catch(() => {})
          if (e instanceof SngError) {
            return reply.status(409).send({ error: e.message, code: e.code })
          }
          throw e
        }
        const detail = await sng.getSng(pool, created.id)
        return reply.status(201).send(toSngInfo(detail, userId))
      }

      try {
        const ticket = await issueTicket(pool,wallet,'poker',created.id,userId)
        const detail = await sng.getSng(pool, created.id)
        return reply.status(201).send({ ...toSngInfo(detail, userId), ticket })
      } catch (e) {
        await sng.cancelSng(pool, created.id).catch(() => {})
        if (e instanceof SngError) return reply.status(409).send({ error: e.message, code: e.code })
        throw e
      }
    },
  )

  // GET /api/sngs: list open tables (auth optional)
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
      return open.map(s => toSngInfo(s, userId))
    },
  )

  // GET /api/sngs/:id; table detail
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
      return toSngInfo(detail, request.user!.id)!
    },
  )

  // GET /api/sngs/:id/hand-history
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
        table_id: string; sng_id: string; event_log: unknown; placements: unknown
      }>(
        `SELECT table_id, sng_id, event_log, placements FROM hand_histories WHERE table_id = $1 OR sng_id = $1 LIMIT 1`,
        [id],
      )
      if (!row) return reply.status(404).send({ error: 'Hand history not found' })
      // Redact other players' hole cards and strip seed_reveal so mucked hands
      // cannot be reconstructed by replaying shuffleWithSeed(freshDeck(), seed).
      const events = (row.event_log as unknown[])
        .filter((e: any) => e?.type !== 'seed_reveal')
        .map((e: any) => {
          if (e.type === 'cards_dealt' && e.userId !== userId) {
            return { ...e, payload: { cardCount: (e.payload?.cards as unknown[])?.length ?? 2 } }
          }
          return e
        })
      return { tableId: row.table_id, sngId: row.sng_id, placements: row.placements, events }
    },
  )

  // POST /api/sngs/:id/register
  // Free tables: immediate registration.
  // Paid tables: return a sponsored, user-bound bank transfer ticket.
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

      // Check table type
      const { rows: [tmpl] } = await pool.query<{ buyin_uatom: string; fee_uatom: string; escrow_contract: string | null }>(
        `SELECT t.buyin_uatom, t.fee_uatom, s.escrow_contract FROM sngs s JOIN sng_templates t ON t.id = s.template_id WHERE s.id = $1`,
        [id],
      )
      if (!tmpl) return reply.status(404).send({ error: 'Not found' })
      const buyIn = BigInt(tmpl.buyin_uatom)
      const isFree = buyIn === 0n
      if (tmpl.escrow_contract || BigInt(tmpl.fee_uatom) !== 0n) return reply.status(409).send({ error: 'Legacy contract under review' })

      if (isFree) {
        // Direct registration for free tables
        try {
          const result = await sng.register(pool, id, userId, { skipBalanceCheck: freePlay })
          publishEvent?.('poker:sng:seat_filled', { sngId: id })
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
      }

      const ticket = await issueTicket(pool,wallet,'poker',id,userId)
      return reply.status(202).send({ ticket })
    },
  )

  // Legacy deposit requests remain in the audit history. Never use an old
  // confirmation to seat a player in a new wallet game.

  // DELETE /api/sngs/:id/register; unregister self from a waiting table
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
        // Also expire any pending join request so the slot is freed
        await sng.expireJoinRequest(pool, id, userId)
        return { ok: true }
      } catch (e) {
        if (e instanceof SngError) return reply.status(409).send({ error: e.message, code: e.code })
        throw e
      }
    },
  )

  // DELETE /api/sngs/:id; cancel a registering SNG (admin only)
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
      buttonSeat: Math.floor(Math.random() * seats.length),
      turnTimeoutMs,
      streetTransitionMs,
      showdownTransitionMs,
    }

    const { created, config: stored } = await sng.registerRoom(pool, tableId, sngId, config)
    if (created) publishEvent?.('poker:sng:started', { sngId })
    await onSngStarted?.(tableId, sngId, stored as RoomTableConfig)
    log.info({ sngId, tableId }, 'SNG launched: room created')
  } catch (err) {
    log.warn({ err, sngId }, 'Launch not finished; it is retried until the room runs')
  }
}
