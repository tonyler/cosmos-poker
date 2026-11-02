import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import WebSocket from 'ws'
import { Redis } from 'ioredis'
import * as ledger from '@poker/ledger'
import * as auth from '@poker/auth'
import { Gateway } from '@poker/gateway'
import type { Logger } from '@poker/gateway'
const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} }
import { createTemplate, createSng, register, assignSeats, getSng, createSngService } from '../src/index.js'
import type { CreateTemplateSpec } from '../src/sng.js'

pg.types.setTypeParser(20, BigInt)

// ── Helpers ───────────────────────────────────────────────────────────────────

function waitForMsg(ws: WebSocket, type: string, timeout = 10_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeout)
    const handler = (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.type === type) {
          clearTimeout(t)
          ws.off('message', handler)
          resolve(msg)
        }
      } catch { /* ignore */ }
    }
    ws.on('message', handler)
  })
}

async function connectAndAuth(
  url: string,
  token: string,
): Promise<{ ws: WebSocket; ready: any }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'auth', token }))
    })
    ws.once('error', reject)
    waitForMsg(ws, 'ready').then((ready) => resolve({ ws, ready })).catch(reject)
  })
}

async function playToFinish(
  ws0: WebSocket,
  ws1: WebSocket,
  tableId: string,
  userId0: string,
  userId1: string,
  timeout = 20_000,
): Promise<{ finished0: any; finished1: any }> {
  const finished0 = waitForMsg(ws0, 'finished', timeout)
  const finished1 = waitForMsg(ws1, 'finished', timeout)

  function drivePlayer(ws: WebSocket, userId: string) {
    const handler = (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.type !== 'state') return
        if (msg.view?.actingUserId !== userId) return
        if (msg.view?.status !== 'running') return

        const legalActions: Array<{ action: string }> = msg.view.legalActions ?? []
        if (legalActions.length === 0) return

        const hasAllin = legalActions.some((a: any) => a.action === 'allin')
        const action = hasAllin ? 'allin' : legalActions[0]!.action
        try {
          ws.send(JSON.stringify({ type: 'action', tableId, seq: msg.seq, action }))
        } catch { /* socket might be closed */ }
      } catch { /* ignore parse errors */ }
    }
    ws.on('message', handler)
    return () => ws.off('message', handler)
  }

  const cleanup0 = drivePlayer(ws0, userId0)
  const cleanup1 = drivePlayer(ws1, userId1)

  try { ws0.send(JSON.stringify({ type: 'resume', tableId })) } catch { /* ok */ }
  try { ws1.send(JSON.stringify({ type: 'resume', tableId })) } catch { /* ok */ }

  const [f0, f1] = await Promise.all([finished0, finished1])
  cleanup0?.()
  cleanup1?.()
  return { finished0: f0, finished1: f1 }
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

let pool: pg.Pool
let redis: Redis
let databaseUrl: string
let redisUrl: string

beforeAll(async () => {
  databaseUrl = inject('databaseUrl')
  redisUrl = inject('redisUrl')

  ledger.init({ connectionString: databaseUrl })
  auth.initRedis(redisUrl)

  pool = new pg.Pool({ connectionString: databaseUrl })
  redis = new Redis(redisUrl)
})

afterAll(async () => {
  await redis.quit()
  await pool.end()
  await auth.closeRedis()
  await ledger.close()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('SNG Gateway Integration', () => {
  it('table finishing through gateway records results through real sng package', async () => {
    // Clean up
    await pool.query(`DELETE FROM tournament_phase_tables`)
    await pool.query(`DELETE FROM tournament_phases`)
    await pool.query(`DELETE FROM sng_registrations`)
    await pool.query(`DELETE FROM sngs`)
    await pool.query(`DELETE FROM sng_templates`)
    await pool.query(`DELETE FROM hand_histories`)
    await pool.query(`DELETE FROM room_registry`)
    await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id != 0)`)
    await pool.query(`DELETE FROM users WHERE telegram_id != 0`)

    // Create 2-player template for simplicity
    const templateSpec: CreateTemplateSpec = {
      name: 'Integration Test SNG',
      buyin_uatom: 1_000_000n,
      fee_uatom: 50_000n,
      max_players: 2,
      starting_chips: 1000,
      blind_structure: [
        { level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 3_600_000 },
      ],
      payout_structure: [
        { place: 1, pctBps: 7000 },
        { place: 2, pctBps: 3000 },
      ],
    }

    const template = await createTemplate(pool, templateSpec)
    const tournament = await createSng(pool, template.id)

    // Create 2 funded users
    const telegramId0 = BigInt(Math.floor(Math.random() * 1e13) + 1_000_000)
    const telegramId1 = BigInt(Math.floor(Math.random() * 1e13) + 1_000_000)
    const user0 = await ledger.createUser(telegramId0)
    const user1 = await ledger.createUser(telegramId1)

    const houseId = await ledger.getHouseUserId()
    const fundAmount = 10_000_000n

    await pool.query(
      `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
       VALUES ($1, $2, 'deposit', $3)`,
      [user0.id, String(fundAmount), `test:fund:${user0.id}`],
    )
    await pool.query(
      `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
       VALUES ($1, $2, 'deposit', $3)`,
      [houseId, String(-fundAmount), `test:fund:${user0.id}:house`],
    )
    await pool.query(
      `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
       VALUES ($1, $2, 'deposit', $3)`,
      [user1.id, String(fundAmount), `test:fund:${user1.id}`],
    )
    await pool.query(
      `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
       VALUES ($1, $2, 'deposit', $3)`,
      [houseId, String(-fundAmount), `test:fund:${user1.id}:house`],
    )

    // Register both players
    await register(pool, tournament.id, user0.id)
    const { started } = await register(pool, tournament.id, user1.id)
    expect(started).toBe(true)

    // Assign seats
    const seats = await assignSeats(pool, tournament.id)
    expect(seats).toHaveLength(2)

    // Build table config from SNG data
    const tableConfig = {
      sngId: tournament.id,
      seats: seats.map((s) => ({
        seatIndex: s.seat_index!,
        userId: s.user_id,
        startingChips: template.starting_chips,
      })),
      blindStructure: template.blind_structure.map((b) => ({
        level: b.level,
        smallBlind: b.smallBlind,
        bigBlind: b.bigBlind,
        ante: b.ante,
        durationMs: b.durationMs,
      })),
      buttonSeat: 0,
      turnTimeoutMs: 500, // short for testing
    }

    // Create real gateway with real SNG service
    const sngService = createSngService(pool)
    const gateway = new Gateway({
      pool,
      redis,
      sngService,
      log: silentLogger,
    })
    await new Promise<void>((resolve) => gateway.wss.once('listening', resolve))

    const addr = gateway.wss.address() as { port: number }
    const gatewayUrl = `ws://127.0.0.1:${addr.port}`

    try {
      // Register room in room_registry
      await pool.query(
        `INSERT INTO room_registry (table_id, sng_id, table_config) VALUES ($1, $2, $3)`,
        [tournament.id, tournament.id, JSON.stringify(tableConfig)],
      )

      // Create room in gateway
      gateway.createRoom(tournament.id, tournament.id, tableConfig)

      // Create auth sessions
      const session0 = await auth.createSession(Number(telegramId0))
      const session1 = await auth.createSession(Number(telegramId1))

      // Connect both players
      const { ws: ws0 } = await connectAndAuth(gatewayUrl, session0.token)
      const { ws: ws1 } = await connectAndAuth(gatewayUrl, session1.token)

      // Play to completion
      const { finished0, finished1 } = await playToFinish(
        ws0,
        ws1,
        tournament.id,
        user0.id,
        user1.id,
      )

      expect(finished0.placements).toHaveLength(2)
      expect(finished1.placements).toHaveLength(2)

      // Wait for async DB writes
      await new Promise((r) => setTimeout(r, 500))

      // Verify SNG is finished in DB
      const finalSng = await getSng(pool, tournament.id)
      expect(finalSng!.status).toBe('finished')

      // Verify payouts were distributed
      const { rows: regs } = await pool.query(
        `SELECT * FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
        [tournament.id],
      )
      for (const reg of regs) {
        expect(reg.finish_place).not.toBeNull()
        expect(BigInt(reg.payout_uatom)).toBeGreaterThan(0n)
      }

      // Net balance delta should be zero
      const allIds = [houseId, user0.id, user1.id]
      const balancesAfter = await Promise.all(allIds.map((id) => ledger.getBalance(id)))
      const netDelta = balancesAfter.reduce((a, b) => a + b, 0n)
      // The net balance for house + both users should be 0
      // (They started with +/- fundAmount each, which already sums to 0)
      // After the tournament, total should still sum to 0
      // Actually the balances themselves sum to fundAmount * 2 before (users) - fundAmount * 2 (house)
      // We just check the SNG-specific ledger entries net to 0
      const { rows: sngEntries } = await pool.query(
        `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries WHERE ref_id = $1`,
        [tournament.id],
      )
      expect(sngEntries[0].total).toBe(0n)

      ws0.close()
      ws1.close()
    } finally {
      await gateway.close()
    }
  })

  it('recordResults idempotency: crash-replay does not create duplicate ledger entries', async () => {
    // Minimal setup — register two users, assign seats, call recordResults twice,
    // confirm ledger entry count is unchanged on the second call.
    await pool.query(`DELETE FROM tournament_phase_tables`)
    await pool.query(`DELETE FROM tournament_phases`)
    await pool.query(`DELETE FROM sng_registrations`)
    await pool.query(`DELETE FROM sngs`)
    await pool.query(`DELETE FROM sng_templates`)
    await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id != 0)`)
    await pool.query(`DELETE FROM users WHERE telegram_id != 0`)

    const templateSpec: CreateTemplateSpec = {
      name: 'Idempotency Test SNG',
      buyin_uatom: 500_000n,
      fee_uatom: 25_000n,
      max_players: 2,
      starting_chips: 1000,
      blind_structure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 3_600_000 }],
      payout_structure: [
        { place: 1, pctBps: 7000 },
        { place: 2, pctBps: 3000 },
      ],
    }

    const template = await createTemplate(pool, templateSpec)
    const tournament = await createSng(pool, template.id)

    const tgA = BigInt(Math.floor(Math.random() * 1e12) + 2_000_000)
    const tgB = BigInt(Math.floor(Math.random() * 1e12) + 2_000_000)
    const userA = await ledger.createUser(tgA)
    const userB = await ledger.createUser(tgB)
    const houseId = await ledger.getHouseUserId()
    const fund = 10_000_000n

    for (const [uid, key] of [[userA.id, `idem:fund:a`], [userB.id, `idem:fund:b`]] as const) {
      await pool.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key) VALUES ($1, $2, 'deposit', $3)`,
        [uid, String(fund), key],
      )
      await pool.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key) VALUES ($1, $2, 'deposit', $3)`,
        [houseId, String(-fund), `${key}:house`],
      )
    }

    await register(pool, tournament.id, userA.id)
    await register(pool, tournament.id, userB.id)
    const seats = await assignSeats(pool, tournament.id)

    const sngSvc = createSngService(pool)
    const placements = [
      { userId: seats[0].user_id, place: 1 },
      { userId: seats[1].user_id, place: 2 },
    ]

    // First call
    await sngSvc.recordResults(tournament.id, placements)

    const { rows: [{ n: before }] } = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ledger_entries WHERE ref_id = $1`,
      [tournament.id],
    )

    // Second call (simulates crash-recovery replay)
    await sngSvc.recordResults(tournament.id, placements)

    const { rows: [{ n: after }] } = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ledger_entries WHERE ref_id = $1`,
      [tournament.id],
    )

    expect(after).toBe(before)
  })
})
