/**
 * End-to-end test: full SNG lifecycle, no mocks, no live chain.
 *
 * Global setup (e2e-global-setup.ts) spins testcontainers for Postgres + Redis
 * and runs all migrations before this file runs.
 *
 * API and Gateway run in-process, wired via onSngStarted callback so there's
 * no network hop between them. All other interactions go through the real HTTP
 * and WebSocket interfaces.
 *
 * Parts covered:
 *   Part 2 — 9-step SNG lifecycle
 *   Part 3 — end-to-end invariants
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import crypto from 'node:crypto'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import WebSocket from 'ws'
import type { FastifyInstance } from 'fastify'

import { buildApp } from '../packages/api/src/app.js'
import { login, makeConfig, testWallet } from '../packages/api/tests/helpers.js'
import { Gateway, recoverRooms, silentLogger } from '@poker/gateway'
import type { SngService } from '@poker/gateway'
import { createSngService } from '@poker/sng'
import { verifyDeal, type GameEvent } from '@poker/table'

// ─── Constants ───────────────────────────────────────────────────────────────

const BUYIN_UATOM = 5_000_000n   // 5 ATOM
const FEE_UATOM   = 250_000n     // 0.25 ATOM
const CREDIT_UATOM = 10_000_000n // 10 ATOM credit per user

// ─── Low-level helpers ────────────────────────────────────────────────────────

/** The account test wallet `n` signed in as. */
async function getUserId(pool: pg.Pool, n: number): Promise<string> {
  const { address } = await testWallet(n)
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM users WHERE wallet_address = $1', [address])
  if (!rows[0]) throw new Error(`no user for test wallet ${n}`)
  return rows[0].id
}

async function creditUser(pool: pg.Pool, userId: string, amount: bigint, key: string): Promise<void> {
  await pool.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
     VALUES ($1, $2, 'deposit', $3)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [userId, String(amount), key],
  )
}

/** Resolves when a WS message of the given type arrives, or rejects on timeout. */
function waitForMsg(ws: WebSocket, type: string, timeout = 20_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for '${type}'`)), timeout)
    const handler = (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>
        if (msg['type'] === type) {
          clearTimeout(t)
          ws.removeListener('message', handler)
          resolve(msg)
        }
      } catch { /* skip malformed */ }
    }
    ws.on('message', handler)
  })
}

/**
 * Connect to the gateway, auth, and wait for the 'ready' message.
 * Returns the ready message and the raw frames array (mutated as messages arrive).
 */
async function connectAndAuth(
  gatewayUrl: string,
  token: string,
): Promise<{ ws: WebSocket; frames: string[]; ready: Record<string, unknown> }> {
  const frames: string[] = []
  const ws = new WebSocket(gatewayUrl)
  ws.on('message', raw => frames.push(raw.toString()))
  await new Promise<void>(r => ws.once('open', r))
  const readyP = waitForMsg(ws, 'ready')
  ws.send(JSON.stringify({ type: 'auth', token }))
  const ready = await readyP
  return { ws, frames, ready }
}

/**
 * Drive both players to completion.
 * Strategy: all-in whenever possible, else call/check, so a heads-up game ends
 * in a hand or two (call/check-only can take minutes). Never folds.
 * Resolves with [finished1, finished2] messages.
 */
function playToFinish(
  ws0: WebSocket,
  ws1: WebSocket,
  tableId: string,
  userId0: string,
  userId1: string,
  timeout = 60_000,
): Promise<[Record<string, unknown>, Record<string, unknown>]> {
  const f0 = waitForMsg(ws0, 'finished', timeout)
  const f1 = waitForMsg(ws1, 'finished', timeout)

  function drive(ws: WebSocket, userId: string) {
    const h = (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>
        if (msg['type'] !== 'state') return
        const view = msg['view'] as Record<string, unknown> | null
        if (!view || view['actingUserId'] !== userId || view['status'] !== 'running') return

        const actions = view['legalActions'] as Array<{ action: string }> | null
        if (!actions || actions.length === 0) return

        const hasCall  = actions.some(a => a.action === 'call')
        const hasCheck = actions.some(a => a.action === 'check')
        const hasAllin = actions.some(a => a.action === 'allin')

        const action = hasAllin ? 'allin'
          : hasCall ? 'call'
          : hasCheck ? 'check'
          : actions[0]!.action

        ws.send(JSON.stringify({ type: 'action', tableId, seq: msg['seq'], action }))
      } catch { /* ok */ }
    }
    ws.on('message', h)
    return h
  }

  const h0 = drive(ws0, userId0)
  const h1 = drive(ws1, userId1)

  // Kick both players so they get a state push with actingUserId
  ws0.send(JSON.stringify({ type: 'resume', tableId, lastSeq: 0 }))
  ws1.send(JSON.stringify({ type: 'resume', tableId, lastSeq: 0 }))

  return Promise.all([f0, f1]).finally(() => {
    ws0.removeListener('message', h0)
    ws1.removeListener('message', h1)
  })
}

// ─── Shared in-process stack ─────────────────────────────────────────────────

let pool: pg.Pool
let redis: Redis
let gateway: Gateway
let app: FastifyInstance
let gatewayUrl: string
let recordResultsCalls: Array<{ sngId: string; placements: { userId: string; place: number }[] }>

beforeAll(async () => {
  const dbUrl   = inject('databaseUrl')
  const redisUrl = inject('redisUrl')

  pool = new pg.Pool({ connectionString: dbUrl, max: 5 })
  // pg returns int8 (bigint) as string; parse to BigInt so ledger checks work
  pg.types.setTypeParser(20, (v: string) => BigInt(v))

  redis = new Redis(redisUrl)

  // Wrap the real sng service to spy on recordResults
  recordResultsCalls = []
  const realSvc = createSngService(pool)
  const sngService: SngService = {
    ...realSvc,
    recordResults: async (sngId, placements) => {
      recordResultsCalls.push({ sngId, placements })
      return realSvc.recordResults(sngId, placements)
    },
  }

  // Gateway in-process (port 0 = OS-assigned)
  gateway = new Gateway({ pool, redis, sngService, log: silentLogger })
  await new Promise<void>(r => gateway.wss.once('listening', r))
  const addr = gateway.wss.address() as AddressInfo
  gatewayUrl = `ws://127.0.0.1:${addr.port}`

  // API in-process, onSngStarted wired directly to gateway (no HTTP)
  app = await buildApp({ ...makeConfig(dbUrl, redisUrl), TURN_TIMEOUT_MS: 5_000 }, {
    onSngStarted: (tableId, sngId, config) => { gateway.createRoom(tableId, sngId, config) },
    turnTimeoutMs: 5_000,
  })
})

afterAll(async () => {
  await app.close()
  await gateway.close()
  redis.disconnect()
  await pool.end()
})

it('limits public routes without custom policies by client IP', async () => {
  const requestLiveness = (remoteAddress: string) => app.inject({ url: '/health/live', remoteAddress })
  const clientIp = '192.0.2.1'
  for (let i = 0; i < 300; i++) expect((await requestLiveness(clientIp)).statusCode).toBe(200)
  const limited = await requestLiveness(clientIp)
  expect(limited.statusCode).toBe(429)
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
  expect((await requestLiveness('192.0.2.2')).statusCode).toBe(200)
})

it('lets the wallet poll withdrawal history every five seconds', async () => {
  const token = await login(app, 799_999)
  const headers = { authorization: `Bearer ${token}` }
  for (let i = 0; i < 12; i++) {
    const response = await app.inject({ url: '/api/withdrawals', headers })
    expect(response.statusCode).toBe(200)
  }
})

// ─── Per-test SNG factory ─────────────────────────────────────────────────────

interface SngFixture {
  sngId: string
  token1: string
  token2: string
  userId1: string
  userId2: string
}

let _tidCounter = 800_000
function nextTid() { return ++_tidCounter }

/**
 * Creates a fresh template + SNG + two funded users.
 * Does NOT register them — the caller drives registration.
 */
async function bootstrapSng(): Promise<SngFixture> {
  const tid1 = nextTid()
  const tid2 = nextTid()

  const { rows: [tpl] } = await pool.query<{ id: string }>(
    `INSERT INTO sng_templates
       (name, buyin_uatom, fee_uatom, max_players, starting_chips,
        blind_structure)
     VALUES ($1, $2, $3, 2, 1500,
       '[{"level":0,"smallBlind":50,"bigBlind":100,"ante":0,"durationMs":3600000}]')
     RETURNING id`,
    [`e2e-${Date.now()}-${Math.random()}`, String(BUYIN_UATOM), String(FEE_UATOM)],
  )

  const { rows: [sng] } = await pool.query<{ id: string }>(
    `INSERT INTO sngs (template_id, status) VALUES ($1, 'registering') RETURNING id`,
    [tpl!.id],
  )
  const sngId = sng!.id

  const token1 = await login(app, tid1)
  const token2 = await login(app, tid2)
  const userId1 = await getUserId(pool, tid1)
  const userId2 = await getUserId(pool, tid2)

  await creditUser(pool, userId1, CREDIT_UATOM, `e2e:deposit:${sngId}:u1`)
  await creditUser(pool, userId2, CREDIT_UATOM, `e2e:deposit:${sngId}:u2`)

  return { sngId, token1, token2, userId1, userId2 }
}

/** Register both users via the API; asserts the second returns started=true. */
async function registerBoth(sngId: string, token1: string, token2: string): Promise<void> {
  const r1 = await app.inject({
    method: 'POST', url: `/api/sngs/${sngId}/register`,
    headers: { authorization: `Bearer ${token1}` },
  })
  expect(r1.statusCode).toBe(200)
  expect(JSON.parse(r1.payload).started).toBe(false)

  const r2 = await app.inject({
    method: 'POST', url: `/api/sngs/${sngId}/register`,
    headers: { authorization: `Bearer ${token2}` },
  })
  expect(r2.statusCode).toBe(200)
  expect(JSON.parse(r2.payload).started).toBe(true)
}

// ─── Part 2: SNG lifecycle ────────────────────────────────────────────────────

describe('Part 2: SNG lifecycle (9 steps)', () => {
  it('full 2-player game: registration → running → play → payouts → verify', async () => {
    const { sngId, token1, token2, userId1, userId2 } = await bootstrapSng()
    const baseCallCount = recordResultsCalls.length

    // Steps 1–3 are in bootstrapSng (template, users, credits)

    // Step 4: Register both — assert SNG transitions to 'starting' then 'running'
    await registerBoth(sngId, token1, token2)

    const { rows: [sngRow] } = await pool.query<{ status: string }>(
      'SELECT status FROM sngs WHERE id = $1', [sngId],
    )
    expect(sngRow!.status).toBe('running')
    expect(gateway.getRoom(sngId)).toBeDefined()

    // Step 5: Both connect via WebSocket and receive 'ready' with tableId
    const { ws: ws1, frames: frames1, ready: ready1 } = await connectAndAuth(gatewayUrl, token1)
    const { ws: ws2, frames: frames2, ready: ready2 } = await connectAndAuth(gatewayUrl, token2)

    const tableId = sngId  // 1-to-1 mapping
    expect((ready1['tables'] as string[])).toContain(tableId)
    expect((ready2['tables'] as string[])).toContain(tableId)

    // Step 6: Play to completion (call/check strategy, never fold)
    const [fin1, fin2] = await playToFinish(ws1, ws2, tableId, userId1, userId2)

    // Let async DB writes settle
    await new Promise(r => setTimeout(r, 500))

    // Step 7: Both received 'finished' with identical placements
    const placements1 = fin1['placements'] as Array<{ userId: string; place: number }>
    const placements2 = fin2['placements'] as Array<{ userId: string; place: number }>
    expect(placements1).toHaveLength(2)
    expect(placements1).toEqual(placements2)
    const sortedPlaces = placements1.map(p => p.place).sort((a, b) => a - b)
    expect(sortedPlaces).toEqual([1, 2])

    // Step 8: Payouts landed in ledger; total delta across all users = 0
    const { rows: [sumRow] } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total
       FROM ledger_entries WHERE ref_id = $1`,
      [sngId],
    )
    expect(sumRow!.total).toBe(0n)

    // Step 8b: the API shows each player exactly what settlement recorded
    const detail = JSON.parse((await app.inject({
      method: 'GET', url: `/api/sngs/${sngId}`, headers: { authorization: `Bearer ${token1}` },
    })).payload) as { status: string; payoutsUatom: Record<string, string> | null; prize_pool_uatom: string }
    expect(detail.status).toBe('finished')
    const { rows: recorded } = await pool.query<{ user_id: string; payout_uatom: bigint }>(
      `SELECT user_id, payout_uatom FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`, [sngId],
    )
    expect(detail.payoutsUatom).toEqual(Object.fromEntries(recorded.map(r => [r.user_id, String(r.payout_uatom)])))
    const shown = Object.values(detail.payoutsUatom!).reduce((sum, v) => sum + BigInt(v), 0n)
    expect(shown).toBe(BigInt(detail.prize_pool_uatom))

    // Step 9: hand_histories row exists, verifyDeal passes
    const { rows: histRows } = await pool.query<{ event_log: GameEvent[] }>(
      `SELECT event_log FROM hand_histories WHERE table_id = $1`, [tableId],
    )
    expect(histRows).toHaveLength(1)
    const vr = verifyDeal(histRows[0]!.event_log)
    expect(vr.ok, `verifyDeal failed: ${!vr.ok ? (vr as { reason: string }).reason : ''}`).toBe(true)

    // recordResults was called exactly once for this SNG
    const newCalls = recordResultsCalls.slice(baseCallCount)
    expect(newCalls).toHaveLength(1)
    expect(newCalls[0]!.sngId).toBe(sngId)

    ws1.close()
    ws2.close()
  })
})

// ─── Part 3: invariants ───────────────────────────────────────────────────────

describe('Part 3: end-to-end invariants', () => {
  it('no client receives another player\'s hole cards or a live seed in any raw frame', async () => {
    const { sngId, token1, token2, userId1, userId2 } = await bootstrapSng()
    await registerBoth(sngId, token1, token2)

    const { ws: ws1, frames: frames1 } = await connectAndAuth(gatewayUrl, token1)
    const { ws: ws2, frames: frames2 } = await connectAndAuth(gatewayUrl, token2)

    try {
      await playToFinish(ws1, ws2, sngId, userId1, userId2)
      await new Promise(r => setTimeout(r, 300))

      // For every 'event' frame that was a cards_dealt, if the event.userId is the
      // OTHER player, the payload must be redacted (cardCount only, no cards array).
      // We check by identity (event.userId), not by card value — checking by card value
      // produces false positives because cards are reshuffled each hand and a value
      // from player A's hand N can legitimately appear in player B's own hand M.
      for (const [frames, peerId] of [[frames1, userId1], [frames2, userId2]] as const) {
        for (const wire of frames) {
          const parsed = JSON.parse(wire) as {
            type: string
            event?: { type: string; userId?: string; payload: Record<string, unknown> }
          }
          if (parsed.type !== 'event') continue
          if (parsed.event?.type !== 'cards_dealt') continue
          const ev = parsed.event
          if (ev.userId === peerId) {
            // This is OUR own cards — we must see the full payload
            expect(ev.payload['cards']).toBeDefined()
            expect(ev.payload['cardCount']).toBeUndefined()
          } else {
            // This is the OPPONENT's cards — it must be redacted
            expect(ev.payload['cards'], `peer ${peerId} received opponent's hole cards unredacted`).toBeUndefined()
            expect(ev.payload['cardCount']).toBeDefined()
          }
        }
      }

      // No event frame (other than seed_reveal) should carry shuffleSeed
      for (const wire of [...frames1, ...frames2]) {
        const parsed = JSON.parse(wire) as { type: string; event?: { type: string } }
        if (parsed.type === 'event' && parsed.event?.type !== 'seed_reveal') {
          expect(wire).not.toContain('shuffleSeed')
        }
      }
    } finally {
      ws1.close()
      ws2.close()
    }
  })

  it('recordResults is idempotent: re-running produces no duplicate ledger entries', async () => {
    const { sngId, token1, token2, userId1, userId2 } = await bootstrapSng()
    await registerBoth(sngId, token1, token2)

    const { ws: ws1 } = await connectAndAuth(gatewayUrl, token1)
    const { ws: ws2 } = await connectAndAuth(gatewayUrl, token2)
    await playToFinish(ws1, ws2, sngId, userId1, userId2)
    await new Promise(r => setTimeout(r, 400))
    ws1.close()
    ws2.close()

    // Count ledger entries after first run
    const { rows: [before] } = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM ledger_entries WHERE ref_id = $1`, [sngId],
    )

    // Re-run recordResults (should be no-op: SNG already 'finished')
    const { rows: regRows } = await pool.query<{ user_id: string; finish_place: number }>(
      `SELECT user_id, finish_place FROM sng_registrations
       WHERE sng_id = $1 AND finish_place IS NOT NULL`, [sngId],
    )
    const svc = createSngService(pool)
    await svc.recordResults(sngId, regRows.map(r => ({ userId: r.user_id, place: r.finish_place })))

    const { rows: [after] } = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM ledger_entries WHERE ref_id = $1`, [sngId],
    )
    expect(after!.count).toBe(before!.count)

    // Assert globally: no duplicate idempotency_keys anywhere
    const { rows: dupes } = await pool.query(
      `SELECT idempotency_key FROM ledger_entries
       GROUP BY idempotency_key HAVING COUNT(*) > 1`,
    )
    expect(dupes).toHaveLength(0)
  })

  it('kill gateway mid-hand (no history): recovery resumes the room from its snapshot', async () => {
    const { sngId, token1, token2 } = await bootstrapSng()
    await registerBoth(sngId, token1, token2)

    const room = gateway.getRoom(sngId)
    expect(room).toBeDefined()

    // Simulate crash: destroy room without saving history or results
    room!.destroy()
    ;(gateway as unknown as { rooms: Map<string, unknown> }).rooms.delete(sngId)

    // room_registry still shows 'running'
    const { rows: [rrBefore] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [sngId],
    )
    expect(rrBefore!.status).toBe('running')

    // Fresh gateway restart: call recoverRooms
    const freshSvc = createSngService(pool)
    const freshRedis = new Redis(inject('redisUrl'))
    await recoverRooms(pool, freshRedis, freshSvc, silentLogger, gateway)
    await freshRedis.quit()

    // Every room saves a snapshot when it is created: the game resumes.
    expect(gateway.getRoom(sngId)).toBeDefined()
    const { rows: [rrAfter] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [sngId],
    )
    expect(rrAfter!.status).toBe('running')

    // SNG must remain 'running' (not silently finished or wiped)
    const { rows: [sngRow] } = await pool.query<{ status: string }>(
      `SELECT status FROM sngs WHERE id = $1`, [sngId],
    )
    expect(sngRow!.status).toBe('running')
  })

  it('kill gateway after history saved: recovery records results and ledger stays balanced', async () => {
    const { sngId, token1, token2, userId1, userId2 } = await bootstrapSng()
    await registerBoth(sngId, token1, token2)

    const { ws: ws1 } = await connectAndAuth(gatewayUrl, token1)
    const { ws: ws2 } = await connectAndAuth(gatewayUrl, token2)
    await playToFinish(ws1, ws2, sngId, userId1, userId2)
    await new Promise(r => setTimeout(r, 500))
    ws1.close()
    ws2.close()

    // Verify hand_history was persisted
    const { rows: histRows } = await pool.query(
      `SELECT placements FROM hand_histories WHERE table_id = $1`, [sngId],
    )
    expect(histRows).toHaveLength(1)

    // Simulate crash: reset room_registry + SNG status so recovery re-runs
    await pool.query(`UPDATE room_registry SET status = 'running' WHERE table_id = $1`, [sngId])
    await pool.query(`UPDATE sngs SET status = 'running', finished_at = NULL WHERE id = $1`, [sngId])

    // Fresh restart
    const freshSvc = createSngService(pool)
    const freshRedis = new Redis(inject('redisUrl'))
    await recoverRooms(pool, freshRedis, freshSvc, silentLogger, gateway)
    await freshRedis.quit()

    // room_registry → finished
    const { rows: [rr] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [sngId],
    )
    expect(rr!.status).toBe('finished')

    // SNG → finished
    const { rows: [sngRow] } = await pool.query<{ status: string }>(
      `SELECT status FROM sngs WHERE id = $1`, [sngId],
    )
    expect(sngRow!.status).toBe('finished')

    // Ledger still balanced (no double-pay from recovery)
    const { rows: [delta] } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total
       FROM ledger_entries WHERE ref_id = $1`, [sngId],
    )
    expect(delta!.total).toBe(0n)
  })
})
