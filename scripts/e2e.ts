/**
 * End-to-end test: full wallet-escrow SNG lifecycle, no mocks, no live chain.
 *
 * Global setup (e2e-global-setup.ts) spins throwaway Postgres + Redis
 * and runs all migrations before this file runs.
 *
 * API and Gateway run in-process, wired via onSngStarted callback so there's
 * no network hop between them. Paid entries flow through real wallet tickets
 * and verified inbound receipts (0 rake, 100% pot in wallet_payments).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import crypto from 'node:crypto'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import WebSocket from 'ws'
import type { FastifyInstance } from 'fastify'
import { toBech32 } from '@cosmjs/encoding'

import { buildApp } from '../packages/api/src/app.js'
import { ingestWalletTx } from '../packages/api/src/wallet.js'
import { login, makeConfig, testWallet } from '../packages/api/tests/helpers.js'
import { Gateway, recoverRooms, silentLogger } from '@poker/gateway'
import type { SngService } from '@poker/gateway'
import * as sng from '@poker/sng'
import { createSngService } from '@poker/sng'
import { balanced, walletPolicy, walletTotals, type TxData, type WalletPolicy } from '@poker/chain'
import { verifyDeal, type GameEvent } from '@poker/table'

// ─── Constants ───────────────────────────────────────────────────────────────

const BUYIN_ATOM  = '5'
const BUYIN_UATOM = 5_000_000n // 5 ATOM, 0 rake
const ESCROW_ADDR = toBech32('cosmos', new Uint8Array(20).fill(51))
const SPONSOR_ADDR = toBech32('cosmos', new Uint8Array(20).fill(52))
const LEGACY_ADDR = toBech32('cosmos', new Uint8Array(20).fill(53))

const WALLET_POLICY: WalletPolicy = walletPolicy(
  {
    WALLET_ESCROW_ENABLED: 'true',
    WALLET_ESCROW_ADDRESS: ESCROW_ADDR,
    WALLET_FEE_GRANTER: SPONSOR_ADDR,
    WALLET_CONFIRMATIONS: '3',
    WALLET_START_HEIGHT: '100',
    WALLET_GAS: '100000',
    WALLET_GAS_FEE: '2500',
  },
  {
    CHAIN_ID: 'cosmoshub-4',
    DENOM: 'uatom',
    BECH32_PREFIX: 'cosmos',
    DEPOSIT_ADDRESS: LEGACY_ADDR,
    RPC_URL: 'https://rpc.e2e.invalid',
  },
)!

// ─── Low-level helpers ────────────────────────────────────────────────────────

async function getUserId(pool: pg.Pool, n: number): Promise<string> {
  const { address } = await testWallet(n)
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM users WHERE wallet_address = $1', [address])
  if (!rows[0]) throw new Error(`no user for test wallet ${n}`)
  return rows[0].id
}

function makeInboundTx(label: string, sender: string, amount: bigint, memo: string, height = 120): TxData {
  return {
    hash: crypto.createHash('sha256').update(label).digest('hex').toUpperCase(),
    code: 0,
    height,
    memo,
    messages: [
      {
        typeUrl: '/cosmos.bank.v1beta1.MsgSend',
        fromAddress: sender,
        toAddress: ESCROW_ADDR,
        amount: [{ denom: 'uatom', amount: String(amount) }],
      },
    ],
    transfers: [{ recipient: ESCROW_ADDR, sender, amount: `${amount}uatom` }],
  }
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

  ws0.send(JSON.stringify({ type: 'resume', tableId }))
  ws1.send(JSON.stringify({ type: 'resume', tableId }))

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
  const dbUrl    = inject('databaseUrl')
  const redisUrl = inject('redisUrl')

  pool = new pg.Pool({ connectionString: dbUrl, max: 5 })
  pg.types.setTypeParser(20, (v: string) => BigInt(v))
  redis = new Redis(redisUrl)

  await pool.query(
    `INSERT INTO wallet_cursor(chain_id,denom,address,sponsor,confirmations,start_height,gas,gas_fee,height,healthy_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,125,now())
     ON CONFLICT (singleton) DO UPDATE SET
       chain_id=EXCLUDED.chain_id, denom=EXCLUDED.denom, address=EXCLUDED.address,
       sponsor=EXCLUDED.sponsor, confirmations=EXCLUDED.confirmations,
       start_height=EXCLUDED.start_height, gas=EXCLUDED.gas, gas_fee=EXCLUDED.gas_fee,
       height=125, healthy_at=now()`,
    [
      WALLET_POLICY.chainId, WALLET_POLICY.denom, WALLET_POLICY.address, WALLET_POLICY.sponsor,
      WALLET_POLICY.confirmations, WALLET_POLICY.startHeight, WALLET_POLICY.gas, WALLET_POLICY.gasFee,
    ],
  )

  recordResultsCalls = []
  const realSvc = createSngService(pool)
  const sngService: SngService = {
    ...realSvc,
    recordResults: async (sngId, placements) => {
      recordResultsCalls.push({ sngId, placements })
      return realSvc.recordResults(sngId, placements)
    },
  }

  gateway = new Gateway({ pool, redis, sngService, log: silentLogger })
  await new Promise<void>(r => gateway.wss.once('listening', r))
  const addr = gateway.wss.address() as AddressInfo
  gatewayUrl = `ws://127.0.0.1:${addr.port}`

  app = await buildApp(
    { ...makeConfig(dbUrl, redisUrl), TURN_TIMEOUT_MS: 5_000, walletPolicy: WALLET_POLICY },
    {
      onSngStarted: (tableId, sngId, config) => { gateway.createRoom(tableId, sngId, config) },
      turnTimeoutMs: 5_000,
    },
  )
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

it('lets the client poll game history repeatedly within the authenticated rate limit', async () => {
  const token = await login(app, 799_999)
  const headers = { authorization: `Bearer ${token}` }
  for (let i = 0; i < 12; i++) {
    const response = await app.inject({ url: '/api/game-history', headers })
    expect(response.statusCode).toBe(200)
  }
})

// ─── Per-test SNG factory (wallet escrow) ─────────────────────────────────────

interface SngFixture {
  sngId: string
  token1: string
  token2: string
  userId1: string
  userId2: string
  addr1: string
  addr2: string
  creatorMemo: string
}

let _tidCounter = 800_000
function nextTid() { return ++_tidCounter }

/** Creates a 2-player paid wallet-escrow SNG via POST /api/sngs and returns both players + creator ticket. */
async function bootstrapSng(): Promise<SngFixture> {
  const tid1 = nextTid()
  const tid2 = nextTid()

  const token1 = await login(app, tid1)
  const token2 = await login(app, tid2)
  const userId1 = await getUserId(pool, tid1)
  const userId2 = await getUserId(pool, tid2)
  const addr1 = (await testWallet(tid1)).address
  const addr2 = (await testWallet(tid2)).address

  const created = await app.inject({
    method: 'POST',
    url: '/api/sngs',
    headers: { authorization: `Bearer ${token1}` },
    payload: { buyInAtom: BUYIN_ATOM, maxPlayers: 2 },
  })
  expect(created.statusCode).toBe(201)
  const body = JSON.parse(created.payload) as { id: string; ticket: { memo: string; amountUatom: string } }
  expect(body.ticket.amountUatom).toBe(String(BUYIN_UATOM))

  return { sngId: body.id, token1, token2, userId1, userId2, addr1, addr2, creatorMemo: body.ticket.memo }
}

/** Fund both seats through verified wallet receipts and launch the live gateway room. */
async function registerBoth(f: SngFixture): Promise<void> {
  await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`e2e-p1-${f.sngId}`, f.addr1, BUYIN_UATOM, f.creatorMemo), 123)

  const r2 = await app.inject({
    method: 'POST',
    url: `/api/sngs/${f.sngId}/register`,
    headers: { authorization: `Bearer ${f.token2}` },
    payload: {},
  })
  expect(r2.statusCode).toBe(202)
  const { ticket: t2 } = JSON.parse(r2.payload) as { ticket: { memo: string } }

  await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`e2e-p2-${f.sngId}`, f.addr2, BUYIN_UATOM, t2.memo), 123)

  // Launch the filled table immediately instead of waiting for the 5s background ticker.
  const seats = await sng.assignSeats(pool, f.sngId)
  const detail = (await sng.getSng(pool, f.sngId))!
  const cfg = {
    sngId: f.sngId,
    seats: seats.map(s => ({
      seatIndex: s.seat_index!,
      userId: s.user_id,
      startingChips: detail.template.starting_chips,
    })),
    blindStructure: detail.template.blind_structure,
    buttonSeat: 0,
    turnTimeoutMs: 5_000,
    streetTransitionMs: 50,
    showdownTransitionMs: 50,
  }
  const { config: stored } = await sng.registerRoom(pool, f.sngId, f.sngId, cfg)
  gateway.createRoom(f.sngId, f.sngId, stored as typeof cfg)
}

// ─── Part 2: SNG lifecycle ────────────────────────────────────────────────────

describe('Part 2: SNG lifecycle (wallet escrow, 0 rake)', () => {
  it('full 2-player game: tickets → confirmed deposits → play → 100% pot payout → verify', async () => {
    const f = await bootstrapSng()
    const { sngId, token1, token2, userId1, userId2 } = f
    const baseCallCount = recordResultsCalls.length

    await registerBoth(f)

    const { rows: [sngRow] } = await pool.query<{ status: string }>(
      'SELECT status FROM sngs WHERE id = $1', [sngId],
    )
    expect(sngRow!.status).toBe('running')
    expect(gateway.getRoom(sngId)).toBeDefined()

    const { ws: ws1, ready: ready1 } = await connectAndAuth(gatewayUrl, token1)
    const { ws: ws2, ready: ready2 } = await connectAndAuth(gatewayUrl, token2)

    const tableId = sngId
    expect((ready1['tables'] as string[])).toContain(tableId)
    expect((ready2['tables'] as string[])).toContain(tableId)

    const [fin1, fin2] = await playToFinish(ws1, ws2, tableId, userId1, userId2)
    await new Promise(r => setTimeout(r, 500))

    const placements1 = fin1['placements'] as Array<{ userId: string; place: number }>
    const placements2 = fin2['placements'] as Array<{ userId: string; place: number }>
    expect(placements1).toHaveLength(2)
    expect(placements1).toEqual(placements2)
    expect(placements1.map(p => p.place).sort((a, b) => a - b)).toEqual([1, 2])

    // 100% of pot (2 * BUYIN_UATOM, 0 rake) queued in wallet_payments for the winner;
    // legacy ledger_entries must remain completely untouched.
    const winnerId = placements1.find(p => p.place === 1)!.userId
    const { rows: pays } = await pool.query<{ user_id: string; kind: string; amount: bigint }>(
      `SELECT t.user_id, p.kind, p.amount
       FROM wallet_payments p JOIN wallet_tickets t ON t.memo = p.ticket
       WHERE t.game_type = 'poker' AND t.game_id = $1`,
      [sngId],
    )
    expect(pays).toEqual([{ user_id: winnerId, kind: 'prize', amount: BUYIN_UATOM * 2n }])

    const totals = await walletTotals(pool)
    expect(balanced(totals, totals.received - totals.paid)).toBe(true)

    const { rows: [legacyCount] } = await pool.query<{ n: bigint }>(
      `SELECT COUNT(*)::bigint AS n FROM ledger_entries WHERE ref_id = $1`,
      [sngId],
    )
    expect(legacyCount!.n).toBe(0n)

    const detail = JSON.parse((await app.inject({
      method: 'GET', url: `/api/sngs/${sngId}`, headers: { authorization: `Bearer ${token1}` },
    })).payload) as { status: string; payoutsUatom: Record<string, string> | null; prize_pool_uatom: string }
    expect(detail.status).toBe('finished')
    const shown = Object.values(detail.payoutsUatom!).reduce((sum, v) => sum + BigInt(v), 0n)
    expect(shown).toBe(BUYIN_UATOM * 2n)
    expect(detail.prize_pool_uatom).toBe(String(BUYIN_UATOM * 2n))

    const { rows: histRows } = await pool.query<{ event_log: GameEvent[] }>(
      `SELECT event_log FROM hand_histories WHERE table_id = $1`, [tableId],
    )
    expect(histRows).toHaveLength(1)
    const vr = verifyDeal(histRows[0]!.event_log)
    expect(vr.ok, `verifyDeal failed: ${!vr.ok ? (vr as { reason: string }).reason : ''}`).toBe(true)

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
    const f = await bootstrapSng()
    await registerBoth(f)

    const { ws: ws1, frames: frames1 } = await connectAndAuth(gatewayUrl, f.token1)
    const { ws: ws2, frames: frames2 } = await connectAndAuth(gatewayUrl, f.token2)

    try {
      await playToFinish(ws1, ws2, f.sngId, f.userId1, f.userId2)
      await new Promise(r => setTimeout(r, 300))

      for (const [frames, peerId] of [[frames1, f.userId1], [frames2, f.userId2]] as const) {
        for (const wire of frames) {
          const parsed = JSON.parse(wire) as {
            type: string
            event?: { type: string; userId?: string; payload: Record<string, unknown> }
          }
          if (parsed.type !== 'event') continue
          expect(parsed.event?.type).not.toBe('seed_reveal')
          if (parsed.event?.type !== 'cards_dealt') continue
          const ev = parsed.event
          if (ev.userId === peerId) {
            expect(ev.payload['cards']).toBeDefined()
            expect(ev.payload['cardCount']).toBeUndefined()
          } else {
            expect(ev.payload['cards'], `peer ${peerId} received opponent's hole cards unredacted`).toBeUndefined()
            expect(ev.payload['cardCount']).toBeDefined()
          }
        }
      }

      for (const wire of [...frames1, ...frames2]) {
        expect(wire).not.toContain('shuffleSeed')
      }
    } finally {
      ws1.close()
      ws2.close()
    }
  })

  it('recordResults is idempotent: re-running produces no duplicate wallet_payments', async () => {
    const f = await bootstrapSng()
    await registerBoth(f)

    const { ws: ws1 } = await connectAndAuth(gatewayUrl, f.token1)
    const { ws: ws2 } = await connectAndAuth(gatewayUrl, f.token2)
    await playToFinish(ws1, ws2, f.sngId, f.userId1, f.userId2)
    await new Promise(r => setTimeout(r, 400))
    ws1.close()
    ws2.close()

    const countPays = async () => (await pool.query<{ count: bigint }>(
      `SELECT COUNT(*)::bigint AS count FROM wallet_payments p
       JOIN wallet_tickets t ON t.memo = p.ticket
       WHERE t.game_type = 'poker' AND t.game_id = $1`,
      [f.sngId],
    )).rows[0]!.count

    expect(await countPays()).toBe(1n)

    const { rows: regRows } = await pool.query<{ user_id: string; finish_place: number }>(
      `SELECT user_id, finish_place FROM sng_registrations
       WHERE sng_id = $1 AND finish_place IS NOT NULL`, [f.sngId],
    )
    const svc = createSngService(pool)
    await svc.recordResults(f.sngId, regRows.map(r => ({ userId: r.user_id, place: r.finish_place })))

    expect(await countPays()).toBe(1n)
  })

  it('kill gateway mid-hand (no history): recovery resumes the room from its snapshot', async () => {
    const f = await bootstrapSng()
    await registerBoth(f)

    const room = gateway.getRoom(f.sngId)
    expect(room).toBeDefined()

    room!.destroy()
    ;(gateway as unknown as { rooms: Map<string, unknown> }).rooms.delete(f.sngId)

    const { rows: [rrBefore] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [f.sngId],
    )
    expect(rrBefore!.status).toBe('running')

    const freshSvc = createSngService(pool)
    const freshRedis = new Redis(inject('redisUrl'))
    await recoverRooms(pool, freshRedis, freshSvc, silentLogger, gateway)
    await freshRedis.quit()

    expect(gateway.getRoom(f.sngId)).toBeDefined()
    const { rows: [rrAfter] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [f.sngId],
    )
    expect(rrAfter!.status).toBe('running')

    const { rows: [sngRow] } = await pool.query<{ status: string }>(
      `SELECT status FROM sngs WHERE id = $1`, [f.sngId],
    )
    expect(sngRow!.status).toBe('running')
  })

  it('kill gateway after history saved: recovery records results once and wallet escrow stays balanced', async () => {
    const f = await bootstrapSng()
    await registerBoth(f)

    const room = gateway.getRoom(f.sngId)
    expect(room).toBeDefined()

    // Simulate crash right after hand_histories is persisted, before recordResults runs.
    room!.destroy()
    ;(gateway as unknown as { rooms: Map<string, unknown> }).rooms.delete(f.sngId)

    const placements = [
      { userId: f.userId1, place: 1 },
      { userId: f.userId2, place: 2 },
    ]
    await pool.query(
      `INSERT INTO hand_histories (sng_id, table_id, event_log, final_state, placements)
       VALUES ($1, $1, '[]', '{}', $2)`,
      [f.sngId, JSON.stringify(placements)],
    )

    // Fresh restart: recoverRooms finds hand_histories and settles the SNG once.
    const freshSvc = createSngService(pool)
    const freshRedis = new Redis(inject('redisUrl'))
    await recoverRooms(pool, freshRedis, freshSvc, silentLogger, gateway)

    const { rows: [rr] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [f.sngId],
    )
    expect(rr!.status).toBe('finished')

    const { rows: [sngRow] } = await pool.query<{ status: string }>(
      `SELECT status FROM sngs WHERE id = $1`, [f.sngId],
    )
    expect(sngRow!.status).toBe('finished')

    // Simulate crash after sngs settled but before room_registry updated: replay must be a clean no-op.
    await pool.query(`UPDATE room_registry SET status = 'running' WHERE table_id = $1`, [f.sngId])
    await recoverRooms(pool, freshRedis, freshSvc, silentLogger, gateway)
    await freshRedis.quit()

    const { rows: [rrAfterReplay] } = await pool.query<{ status: string }>(
      `SELECT status FROM room_registry WHERE table_id = $1`, [f.sngId],
    )
    expect(rrAfterReplay!.status).toBe('finished')

    const { rows: [payCount] } = await pool.query<{ count: bigint }>(
      `SELECT COUNT(*)::bigint AS count FROM wallet_payments p
       JOIN wallet_tickets t ON t.memo = p.ticket
       WHERE t.game_type = 'poker' AND t.game_id = $1`,
      [f.sngId],
    )
    expect(payCount!.count).toBe(1n)

    const totals = await walletTotals(pool)
    expect(balanced(totals, totals.received - totals.paid)).toBe(true)
  })
})
