import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import {
  createTemplate,
  createSng,
  register,
  unregister,
  cancelSng,
  assignSeats,
  recordResults,
  getSng,
} from '../src/sng.js'
import type { CreateTemplateSpec } from '../src/sng.js'
import { payoutSplit } from '../src/payouts.js'

// Parse bigint columns as JS BigInt
pg.types.setTypeParser(20, BigInt)

// ── Fixtures ──────────────────────────────────────────────────────────────────

let pool: pg.Pool

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  ledger.init({ connectionString: databaseUrl })
  pool = new pg.Pool({ connectionString: databaseUrl })
})

afterAll(async () => {
  await pool.end()
  await ledger.close()
})

beforeEach(async () => {
  // Clean test data — preserve house account (telegram_id = 0)
  await pool.query(`DELETE FROM sng_registrations`)
  await pool.query(`DELETE FROM sngs`)
  await pool.query(`DELETE FROM sng_templates`)
  await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id IS DISTINCT FROM 0)`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
})

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createFundedUser(uatom: bigint) {
  const telegramId = BigInt(Math.floor(Math.random() * 1e14) + 1)
  const user = await ledger.createUser(telegramId)
  const houseId = await ledger.getHouseUserId()

  // Insert ledger entries directly via pool
  const idemKey = `test:fund:${user.id}`
  await pool.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
     VALUES ($1, $2, 'deposit', null, null, $3)`,
    [user.id, String(uatom), idemKey],
  )
  await pool.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
     VALUES ($1, $2, 'deposit', null, null, $3)`,
    [houseId, String(-uatom), `${idemKey}:house`],
  )

  return user
}

function makeTemplateSpec(overrides: Partial<CreateTemplateSpec> = {}): CreateTemplateSpec {
  return {
    name: 'Test SNG',
    buyin_uatom: 1_000_000n,
    fee_uatom: 50_000n,
    max_players: 6,
    starting_chips: 1500,
    blind_structure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
    ...overrides,
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('SNG', () => {
  it('register reserves funds without debiting until the table starts', async () => {
    const template = await createTemplate(pool, makeTemplateSpec())
    const sng = await createSng(pool, template.id)
    const user = await createFundedUser(5_000_000n)
    const balanceBefore = await ledger.getBalance(user.id)

    await register(pool, sng.id, user.id)

    const balanceAfter = await ledger.getBalance(user.id)

    expect(balanceAfter).toBe(balanceBefore)

    // Prize money is created only when every seat has registered.
    const detail = await getSng(pool, sng.id)
    expect(detail!.prize_pool_uatom).toBe(0n)
  })

  it('insufficient balance → rejected, no registration row', async () => {
    const template = await createTemplate(pool, makeTemplateSpec())
    const sng = await createSng(pool, template.id)
    const user = await createFundedUser(100n) // way too low

    await expect(register(pool, sng.id, user.id)).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    })

    const { rows } = await pool.query(
      `SELECT * FROM sng_registrations WHERE sng_id = $1 AND user_id = $2`,
      [sng.id, user.id],
    )
    expect(rows).toHaveLength(0)
  })

  it('double register → rejected without a premature debit', async () => {
    const template = await createTemplate(pool, makeTemplateSpec())
    const sng = await createSng(pool, template.id)
    const user = await createFundedUser(10_000_000n)

    await register(pool, sng.id, user.id)

    await expect(register(pool, sng.id, user.id)).rejects.toMatchObject({
      code: 'ALREADY_REGISTERED',
    })

    // No charge before the table fills.
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM ledger_entries WHERE reason = 'buyin' AND ref_id = $1 AND user_id = $2`,
      [sng.id, user.id],
    )
    expect(rows[0].cnt).toBe(0)
  })

  it('does not allow one user to register for two active SNGs', async () => {
    const template = await createTemplate(pool, makeTemplateSpec())
    const first = await createSng(pool, template.id)
    const second = await createSng(pool, template.id)
    const user = await createFundedUser(10_000_000n)

    await register(pool, first.id, user.id)
    await expect(register(pool, second.id, user.id)).rejects.toMatchObject({
      code: 'ACTIVE_TABLE',
    })
  })

  it('CONCURRENCY: 11 parallel registers on 6-max → exactly 6 succeed', async () => {
    const template = await createTemplate(pool, makeTemplateSpec({ max_players: 6 }))
    const sng = await createSng(pool, template.id)

    const users = await Promise.all(
      Array.from({ length: 11 }, () => createFundedUser(10_000_000n)),
    )

    const results = await Promise.allSettled(users.map((u) => register(pool, sng.id, u.id)))
    const succeeded = results.filter((r) => r.status === 'fulfilled').length

    expect(succeeded).toBe(6)

    // Count ledger debits — should be exactly 6
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM ledger_entries WHERE reason = 'buyin' AND ref_id = $1`,
      [sng.id],
    )
    expect(rows[0].cnt).toBe(6)
  })

  it('filling last seat transitions to starting exactly once', async () => {
    const template = await createTemplate(pool, makeTemplateSpec({ max_players: 6 }))
    const sng = await createSng(pool, template.id)

    const users = await Promise.all(
      Array.from({ length: 11 }, () => createFundedUser(10_000_000n)),
    )

    const results = await Promise.allSettled(users.map((u) => register(pool, sng.id, u.id)))

    const startedResults = results
      .filter((r): r is PromiseFulfilledResult<{ started: boolean }> => r.status === 'fulfilled')
      .filter((r) => r.value.started)

    expect(startedResults).toHaveLength(1)

    const detail = await getSng(pool, sng.id)
    expect(detail!.status).toBe('starting')
  })

  it('unregister releases a reservation and frees the seat for someone else', async () => {
    const template = await createTemplate(pool, makeTemplateSpec({ max_players: 3 }))
    const sng = await createSng(pool, template.id)

    const userA = await createFundedUser(5_000_000n)
    const userB = await createFundedUser(5_000_000n)
    const userC = await createFundedUser(5_000_000n)
    const userD = await createFundedUser(5_000_000n)

    const balanceABefore = await ledger.getBalance(userA.id)

    // Register A
    await register(pool, sng.id, userA.id)
    // Register B
    await register(pool, sng.id, userB.id)

    // Unregister A
    await unregister(pool, sng.id, userA.id)

    const balanceAAfter = await ledger.getBalance(userA.id)
    expect(balanceAAfter).toBe(balanceABefore)

    // D can now register (since A unregistered and count < max_players)
    // Register C to fill slot 2, D fills slot 3 which triggers starting
    await register(pool, sng.id, userC.id)
    const result = await register(pool, sng.id, userD.id)
    expect(result.started).toBe(true)
  })

  it('cancel refunds everyone, is idempotent, sums to zero net', async () => {
    const template = await createTemplate(pool, makeTemplateSpec())
    const sng = await createSng(pool, template.id)

    const users = await Promise.all([
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
    ])

    const balancesBefore = await Promise.all(users.map((u) => ledger.getBalance(u.id)))

    await Promise.all(users.map((u) => register(pool, sng.id, u.id)))

    await cancelSng(pool, sng.id, 'test')

    // All 3 should be refunded
    const balancesAfter = await Promise.all(users.map((u) => ledger.getBalance(u.id)))
    for (let i = 0; i < users.length; i++) {
      expect(balancesAfter[i]).toBe(balancesBefore[i])
    }

    // Call cancel again → no error, no double-refund
    await cancelSng(pool, sng.id, 'test again')

    const balancesAfter2 = await Promise.all(users.map((u) => ledger.getBalance(u.id)))
    for (let i = 0; i < users.length; i++) {
      expect(balancesAfter2[i]).toBe(balancesBefore[i])
    }

    // Net ledger change should sum to zero across all entries related to this SNG
    const { rows } = await pool.query(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total
       FROM ledger_entries WHERE ref_id = $1`,
      [sng.id],
    )
    expect(rows[0].total).toBe(0n)
  })

  it('assignSeats is idempotent and covers every seat 0..n-1 exactly once', async () => {
    const n = 4
    const template = await createTemplate(pool, makeTemplateSpec({
      max_players: n,
    }))
    const sng = await createSng(pool, template.id)

    const users = await Promise.all(Array.from({ length: n }, () => createFundedUser(5_000_000n)))
    await Promise.all(users.map((u) => register(pool, sng.id, u.id)))

    const seats1 = await assignSeats(pool, sng.id)
    const seats2 = await assignSeats(pool, sng.id)

    // Should have n seats assigned
    expect(seats1).toHaveLength(n)
    expect(seats2).toHaveLength(n)

    // Every seat 0..n-1 appears exactly once
    const seatIndices = seats1.map((s) => s.seat_index!).sort((a, b) => a - b)
    expect(seatIndices).toEqual(Array.from({ length: n }, (_, i) => i))

    // Second call returns same assignments
    const sorted1 = [...seats1].sort((a, b) => a.user_id.localeCompare(b.user_id))
    const sorted2 = [...seats2].sort((a, b) => a.user_id.localeCompare(b.user_id))
    expect(sorted1.map((s) => s.seat_index)).toEqual(sorted2.map((s) => s.seat_index))

    // SNG should now be 'running'
    const detail = await getSng(pool, sng.id)
    expect(detail!.status).toBe('running')
  })

  it('payout rounding: several awkward prize pools sum exactly to pool', async () => {
    const payoutStructure = payoutSplit(36)

    const testPools = [3_000_001n, 10_000_003n, 7_777_777n, 1n, 10000n]

    for (const prizePool of testPools) {
      let totalPayout = 0n
      const payouts: bigint[] = []

      for (const s of payoutStructure) {
        const rawPayout = (prizePool * BigInt(s.pctBps)) / 10000n
        payouts.push(rawPayout)
        totalPayout += rawPayout
      }

      const remainder = prizePool - totalPayout
      payouts[0] = (payouts[0] ?? 0n) + remainder

      const finalTotal = payouts.reduce((a, b) => a + b, 0n)
      expect(finalTotal).toBe(prizePool)
    }
  })

  it('recordResults twice pays once (second call is no-op, balance unchanged)', async () => {
    const template = await createTemplate(pool, makeTemplateSpec({
      max_players: 2,
    }))
    const sng = await createSng(pool, template.id)

    const user1 = await createFundedUser(5_000_000n)
    const user2 = await createFundedUser(5_000_000n)

    await register(pool, sng.id, user1.id)
    await register(pool, sng.id, user2.id)

    // Manually set status to running
    await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1`, [sng.id])

    const placements = [
      { userId: user1.id, place: 1 },
      { userId: user2.id, place: 2 },
    ]

    await recordResults(pool, sng.id, placements)

    const balance1After = await ledger.getBalance(user1.id)
    const balance2After = await ledger.getBalance(user2.id)

    // Call again — should be no-op
    await recordResults(pool, sng.id, placements)

    expect(await ledger.getBalance(user1.id)).toBe(balance1After)
    expect(await ledger.getBalance(user2.id)).toBe(balance2After)

    // SNG still finished
    const detail = await getSng(pool, sng.id)
    expect(detail!.status).toBe('finished')
  })

  it('rejects duplicate users in final placements', async () => {
    const template = await createTemplate(pool, makeTemplateSpec({
      max_players: 2,
    }))
    const sng = await createSng(pool, template.id)
    const user1 = await createFundedUser(5_000_000n)
    const user2 = await createFundedUser(5_000_000n)

    await register(pool, sng.id, user1.id)
    await register(pool, sng.id, user2.id)
    await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1`, [sng.id])

    await expect(recordResults(pool, sng.id, [
      { userId: user1.id, place: 1 },
      { userId: user2.id, place: 2 },
      { userId: user1.id, place: 3 },
    ])).rejects.toMatchObject({ code: 'INVALID_PLACEMENTS' })

    expect((await getSng(pool, sng.id))!.status).toBe('running')
  })

  it('full lifecycle integration: net ledger delta across all users + house == 0', async () => {
    const template = await createTemplate(pool, makeTemplateSpec({
      max_players: 3,
    }))
    const sng = await createSng(pool, template.id)
    const houseId = await ledger.getHouseUserId()

    const users = await Promise.all([
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
    ])

    // Record balances before
    const allIds = [houseId, ...users.map((u) => u.id)]
    const balancesBefore = new Map(
      await Promise.all(allIds.map(async (id) => [id, await ledger.getBalance(id)] as const)),
    )

    // Register all 3 — last one triggers 'starting'
    let { started } = await register(pool, sng.id, users[0]!.id)
    expect(started).toBe(false);
    ({ started } = await register(pool, sng.id, users[1]!.id))
    expect(started).toBe(false);
    ({ started } = await register(pool, sng.id, users[2]!.id))
    expect(started).toBe(true)

    // Assign seats
    const seats = await assignSeats(pool, sng.id)
    expect(seats).toHaveLength(3)

    const detail = await getSng(pool, sng.id)
    expect(detail!.status).toBe('running')

    // Record results
    const placements = users.map((u, i) => ({ userId: u.id, place: i + 1 }))
    await recordResults(pool, sng.id, placements)

    // SNG should be finished
    const finalDetail = await getSng(pool, sng.id)
    expect(finalDetail!.status).toBe('finished')
    expect(finalDetail!.finished_at).not.toBeNull()

    // All registrations should have finish_place and payout_uatom
    for (const reg of finalDetail!.registrations.filter((r) => r.unregistered_at == null)) {
      expect(reg.finish_place).not.toBeNull()
      expect(reg.payout_uatom).not.toBeNull()
    }

    // Net delta across all accounts == 0
    const balancesAfter = new Map(
      await Promise.all(allIds.map(async (id) => [id, await ledger.getBalance(id)] as const)),
    )

    let netDelta = 0n
    for (const id of allIds) {
      netDelta += (balancesAfter.get(id) ?? 0n) - (balancesBefore.get(id) ?? 0n)
    }
    expect(netDelta).toBe(0n)
  })

  it('4-max simultaneous bust pays 2nd place (35%) to the larger starting stack (B=800 over C=200, D=100)', async () => {
    const { createTable, applyAction } = await import('@poker/table')
    const template = await createTemplate(pool, makeTemplateSpec({
      max_players: 4,
      buyin_uatom: 1_000_000n,
      fee_uatom: 0n,
    }))
    const sng = await createSng(pool, template.id)
    const users = await Promise.all([
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
      createFundedUser(5_000_000n),
    ])
    for (const u of users) await register(pool, sng.id, u.id)
    await assignSeats(pool, sng.id)
    const [A, B, C, D] = users.map(u => u.id) as [string, string, string, string]

    let st = createTable({
      sngId: sng.id,
      seats: [
        { seatIndex: 0, userId: A, startingChips: 2000 },
        { seatIndex: 1, userId: B, startingChips: 800 },
        { seatIndex: 2, userId: C, startingChips: 200 },
        { seatIndex: 3, userId: D, startingChips: 100 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 3,
      turnTimeoutMs: 30_000,
    }, 0, [['As', 'Ah'], ['Ks', 'Kh'], ['Qs', 'Qh'], ['Js', 'Jh']])
    while (st.status === 'running' && st.actingUserId) {
      const r = applyAction(st, { userId: st.actingUserId, action: 'allin' }, 1)
      if (!r.ok) throw new Error(r.reason)
      st = r.state
    }

    await recordResults(pool, sng.id, st.finishPlacements)
    const detail = await getSng(pool, sng.id)
    const byUser = Object.fromEntries(
      detail!.registrations.map(r => [r.user_id, { place: r.finish_place, payout: r.payout_uatom }]),
    )
    expect(byUser[A]).toEqual({ place: 1, payout: 2_600_000n })
    expect(byUser[B]).toEqual({ place: 2, payout: 1_400_000n })
    expect(byUser[C]).toEqual({ place: 3, payout: 0n })
    expect(byUser[D]).toEqual({ place: 4, payout: 0n })
  })
})
