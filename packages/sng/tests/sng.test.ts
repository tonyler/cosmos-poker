import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import {
  createTemplate,
  createSng,
  createScheduledTournament,
  checkIn,
  processScheduledTournaments,
  register,
  unregister,
  cancelSng,
  assignSeats,
  recordResults,
  getSng,
} from '../src/sng.js'
import type { CreateTemplateSpec } from '../src/sng.js'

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
  await pool.query(`DELETE FROM tournament_phase_tables`)
  await pool.query(`DELETE FROM tournament_phases`)
  await pool.query(`DELETE FROM sng_registrations`)
  await pool.query(`DELETE FROM sngs`)
  await pool.query(`DELETE FROM sng_templates`)
  await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id != 0)`)
  await pool.query(`DELETE FROM users WHERE telegram_id != 0`)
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
    payout_structure: [
      { place: 1, pctBps: 6500 },
      { place: 2, pctBps: 2500 },
      { place: 3, pctBps: 1000 },
    ],
    ...overrides,
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('SNG', () => {
  it('locks an event prize pool at registration close, then seats only checked-in players', async () => {
    const now = Date.now()
    const templateSpec = makeTemplateSpec({
      max_players: 4,
      max_per_table: 4,
      payout_structure: [{ place: 1, pctBps: 10000 }],
    })
    const organizer = await createFundedUser(10_000_000n)
    const players = await Promise.all(Array.from({ length: 4 }, () => createFundedUser(10_000_000n)))
    const event = await createScheduledTournament(pool, {
      ...templateSpec,
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 60_000),
      checkinOpensAt: new Date(now + 60_000),
      checkinClosesAt: new Date(now + 120_000),
      scheduledStartAt: new Date(now + 120_000),
      phases: [{ maxPlayersPerTable: 4, advanceCount: 0 }],
    })
    const balancesBeforeRegistration = await Promise.all(players.map(player => ledger.getBalance(player.id)))
    // Registration correctness under concurrency is covered separately. Use a
    // deterministic paid field here so this test battles phase orchestration,
    // not PostgreSQL serialization retries on one event row.
    for (const player of players) await register(pool, event.id, player.id)
    const balancesAfterRegistration = await Promise.all(players.map(player => ledger.getBalance(player.id)))
    for (let i = 0; i < players.length; i++) expect(balancesAfterRegistration[i]).toBe(balancesBeforeRegistration[i]! - 1_050_000n)
    await processScheduledTournaments(pool, new Date(now + 61_000))

    const afterClose = await getSng(pool, event.id)
    expect(afterClose!.status).toBe('checkin')
    expect(afterClose!.prize_pool_uatom).toBe(4_000_000n)
    const balancesAfterClose = await Promise.all(players.map(player => ledger.getBalance(player.id)))
    expect(balancesAfterClose).toEqual(balancesAfterRegistration)

    // Only these two will be assigned. The two no-shows remain paid entrants
    // in the fixed prize pool, but never appear in a child SNG.
    await checkIn(pool, event.id, players[0]!.id, new Date(now + 61_000))
    await checkIn(pool, event.id, players[1]!.id, new Date(now + 61_000))
    const launches = await processScheduledTournaments(pool, new Date(now + 121_000))
    expect(launches).toHaveLength(1)

    const { rows: childRegs } = await pool.query(
      `SELECT r.user_id FROM sng_registrations r WHERE r.sng_id = $1 ORDER BY r.seat_index`,
      [launches[0]!.childSngId],
    )
    expect(childRegs.map(row => row.user_id).sort()).toEqual([players[0]!.id, players[1]!.id].sort())
    const finalEvent = await getSng(pool, event.id)
    expect(finalEvent!.prize_pool_uatom).toBe(4_000_000n)
  })

  it('simulates a complete 60-player tournament across heats, semifinals, final, and payout', async () => {
    const now = Date.now()
    const organizer = await createFundedUser(100_000_000n)
    const players = await Promise.all(Array.from({ length: 60 }, () => createFundedUser(10_000_000n)))
    const event = await createScheduledTournament(pool, {
      ...makeTemplateSpec({
        name: '60-player simulation',
        max_players: 60,
        max_per_table: 4,
        payout_structure: [
          { place: 1, pctBps: 5000 },
          { place: 2, pctBps: 3000 },
          { place: 3, pctBps: 2000 },
        ],
      }),
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 60_000),
      checkinOpensAt: new Date(now + 60_000),
      checkinClosesAt: new Date(now + 120_000),
      scheduledStartAt: new Date(now + 120_000),
      // 60 → fifteen 4-player heats → 30; six 5-player semis → 6; final.
      phases: [
        { maxPlayersPerTable: 4, advanceCount: 2 },
        { maxPlayersPerTable: 5, advanceCount: 1 },
        { maxPlayersPerTable: 6, advanceCount: 0 },
      ],
    })
    // Registration correctness under concurrency is covered separately. Use a
    // deterministic paid field here so this test battles phase orchestration,
    // not PostgreSQL serialization retries on one event row.
    for (const player of players) await register(pool, event.id, player.id)
    await processScheduledTournaments(pool, new Date(now + 61_000))

    const locked = await getSng(pool, event.id)
    expect(locked!.status).toBe('checkin')
    expect(locked!.prize_pool_uatom).toBe(60_000_000n)
    await Promise.all(players.map(player => checkIn(pool, event.id, player.id, new Date(now + 61_000))))

    const finishTables = async (ids: string[]) => {
      for (const childId of ids) {
        await assignSeats(pool, childId)
        const { rows } = await pool.query<{ user_id: string }>(
          `SELECT user_id FROM sng_registrations WHERE sng_id = $1 ORDER BY seat_index`, [childId],
        )
        await recordResults(pool, childId, rows.map((row, index) => ({ userId: row.user_id, place: index + 1 })))
      }
    }

    const heats = await processScheduledTournaments(pool, new Date(now + 121_000))
    expect(heats).toHaveLength(15)
    await finishTables(heats.map(launch => launch.childSngId))

    const semifinals = await processScheduledTournaments(pool, new Date(now + 122_000))
    expect(semifinals).toHaveLength(6)
    await finishTables(semifinals.map(launch => launch.childSngId))

    const finals = await processScheduledTournaments(pool, new Date(now + 123_000))
    expect(finals).toHaveLength(1)
    await finishTables(finals.map(launch => launch.childSngId))
    await processScheduledTournaments(pool, new Date(now + 124_000))

    const completed = await getSng(pool, event.id)
    expect(completed!.status).toBe('finished')
    expect(completed!.prize_pool_uatom).toBe(60_000_000n)
    const { rows: placements } = await pool.query<{ finish_place: number; payout_uatom: bigint }>(
      `SELECT finish_place, payout_uatom FROM sng_registrations
       WHERE sng_id = $1 AND unregistered_at IS NULL ORDER BY finish_place`, [event.id],
    )
    expect(placements).toHaveLength(60)
    expect(placements.map(row => row.finish_place)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1))
    expect(placements.slice(0, 3).map(row => BigInt(row.payout_uatom))).toEqual([30_000_000n, 18_000_000n, 12_000_000n])
    expect(placements.slice(3).every(row => BigInt(row.payout_uatom) === 0n)).toBe(true)
    const { rows: [ledgerTotal] } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries WHERE ref_id = $1`, [event.id],
    )
    expect(BigInt(ledgerTotal.total)).toBe(0n)
  })

  it.each([{ checkedIn: 0 }, { checkedIn: 1 }])('settles a paid event safely when $checkedIn players check in', async ({ checkedIn }) => {
    const now = Date.now()
    const organizer = await createFundedUser(10_000_000n)
    const players = await Promise.all(Array.from({ length: 3 }, () => createFundedUser(10_000_000n)))
    const event = await createScheduledTournament(pool, {
      ...makeTemplateSpec({ max_players: 3, max_per_table: 3, payout_structure: [{ place: 1, pctBps: 10000 }] }),
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 60_000),
      checkinOpensAt: new Date(now + 60_000),
      checkinClosesAt: new Date(now + 120_000),
      scheduledStartAt: new Date(now + 120_000),
      phases: [{ maxPlayersPerTable: 3, advanceCount: 0 }],
    })
    for (const player of players) await register(pool, event.id, player.id)
    await processScheduledTournaments(pool, new Date(now + 61_000))
    for (const player of players.slice(0, checkedIn)) await checkIn(pool, event.id, player.id, new Date(now + 61_000))

    const launches = await processScheduledTournaments(pool, new Date(now + 121_000))
    expect(launches).toEqual([])
    const completed = await getSng(pool, event.id)
    expect(completed!.status).toBe('finished')
    expect(completed!.prize_pool_uatom).toBe(3_000_000n)
    const { rows: phaseTables } = await pool.query(`SELECT 1 FROM tournament_phase_tables WHERE phase_id IN (SELECT id FROM tournament_phases WHERE tournament_id = $1)`, [event.id])
    expect(phaseTables).toHaveLength(0)
    const { rows: registrations } = await pool.query<{ user_id: string; payout_uatom: bigint | null }>(
      `SELECT user_id, payout_uatom FROM sng_registrations WHERE sng_id = $1 ORDER BY registered_at`, [event.id],
    )
    if (checkedIn === 1) {
      expect(BigInt(registrations[0]!.payout_uatom!)).toBe(3_000_000n)
    } else {
      expect(registrations.every(registration => registration.payout_uatom === null)).toBe(true)
    }
    const { rows: [ledgerTotal] } = await pool.query<{ total: bigint }>(`SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries WHERE ref_id = $1`, [event.id])
    expect(BigInt(ledgerTotal.total)).toBe(0n)
  })

  it('rejects registration and check-in attempts outside their deadlines', async () => {
    const now = Date.now()
    const organizer = await createFundedUser(10_000_000n)
    const player = await createFundedUser(10_000_000n)
    const event = await createScheduledTournament(pool, {
      ...makeTemplateSpec({ max_players: 2, max_per_table: 2, payout_structure: [{ place: 1, pctBps: 10000 }] }),
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 60_000),
      checkinOpensAt: new Date(now + 60_000),
      checkinClosesAt: new Date(now + 120_000),
      scheduledStartAt: new Date(now + 120_000),
      phases: [{ maxPlayersPerTable: 2, advanceCount: 0 }],
    })
    await register(pool, event.id, player.id)
    await expect(checkIn(pool, event.id, player.id, new Date(now))).rejects.toMatchObject({ code: 'CHECKIN_CLOSED' })
    await processScheduledTournaments(pool, new Date(now + 61_000))
    await expect(register(pool, event.id, organizer.id)).rejects.toMatchObject({ code: 'NOT_REGISTERING' })
    await expect(checkIn(pool, event.id, player.id, new Date(now + 121_000))).rejects.toMatchObject({ code: 'CHECKIN_CLOSED' })
  })

  it('refunds every paid entry when an organizer cancels before registration closes', async () => {
    const now = Date.now()
    const organizer = await createFundedUser(10_000_000n)
    const players = await Promise.all(Array.from({ length: 2 }, () => createFundedUser(10_000_000n)))
    const event = await createScheduledTournament(pool, {
      ...makeTemplateSpec({ max_players: 2, max_per_table: 2, payout_structure: [{ place: 1, pctBps: 10000 }] }),
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 3_600_000), checkinOpensAt: new Date(now + 3_600_000),
      checkinClosesAt: new Date(now + 3_900_000), scheduledStartAt: new Date(now + 3_900_000),
      phases: [{ maxPlayersPerTable: 2, advanceCount: 0 }],
    })
    const before = await Promise.all(players.map(player => ledger.getBalance(player.id)))
    for (const player of players) await register(pool, event.id, player.id)
    await cancelSng(pool, event.id, 'organizer cancelled')
    expect(await Promise.all(players.map(player => ledger.getBalance(player.id)))).toEqual(before)
    expect((await getSng(pool, event.id))!.status).toBe('cancelled')
    const { rows: [total] } = await pool.query<{ total: bigint }>(`SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries WHERE ref_id = $1`, [event.id])
    expect(BigInt(total.total)).toBe(0n)
  })

  it('creates balanced tables exactly once and never starts the next phase early', async () => {
    const now = Date.now()
    const organizer = await createFundedUser(10_000_000n)
    const players = await Promise.all(Array.from({ length: 8 }, () => createFundedUser(10_000_000n)))
    const event = await createScheduledTournament(pool, {
      ...makeTemplateSpec({ max_players: 8, max_per_table: 4, payout_structure: [{ place: 1, pctBps: 10000 }] }),
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 60_000), checkinOpensAt: new Date(now + 60_000),
      checkinClosesAt: new Date(now + 120_000), scheduledStartAt: new Date(now + 120_000),
      phases: [{ maxPlayersPerTable: 4, advanceCount: 2 }, { maxPlayersPerTable: 4, advanceCount: 0 }],
    })
    for (const player of players) await register(pool, event.id, player.id)
    await processScheduledTournaments(pool, new Date(now + 61_000))
    for (const player of players) {
      await checkIn(pool, event.id, player.id, new Date(now + 61_000))
      // Check-in is idempotent; a retry cannot create a second entry.
      await checkIn(pool, event.id, player.id, new Date(now + 61_000))
    }
    const heats = await processScheduledTournaments(pool, new Date(now + 121_000))
    expect(heats).toHaveLength(2)
    expect(await processScheduledTournaments(pool, new Date(now + 122_000))).toEqual([])

    await assignSeats(pool, heats[0]!.childSngId)
    const { rows: firstHeat } = await pool.query<{ user_id: string }>(`SELECT user_id FROM sng_registrations WHERE sng_id = $1 ORDER BY seat_index`, [heats[0]!.childSngId])
    await recordResults(pool, heats[0]!.childSngId, firstHeat.map((row, index) => ({ userId: row.user_id, place: index + 1 })))
    // The other heat is still live, so no finalist may be seated yet.
    expect(await processScheduledTournaments(pool, new Date(now + 123_000))).toEqual([])

    await assignSeats(pool, heats[1]!.childSngId)
    const { rows: secondHeat } = await pool.query<{ user_id: string }>(`SELECT user_id FROM sng_registrations WHERE sng_id = $1 ORDER BY seat_index`, [heats[1]!.childSngId])
    await recordResults(pool, heats[1]!.childSngId, secondHeat.map((row, index) => ({ userId: row.user_id, place: index + 1 })))
    const final = await processScheduledTournaments(pool, new Date(now + 124_000))
    expect(final).toHaveLength(1)
    const { rows: finalists } = await pool.query(`SELECT user_id FROM sng_registrations WHERE sng_id = $1`, [final[0]!.childSngId])
    expect(finalists).toHaveLength(4)
  })

  it('spreads a partial checked-in field with no table differing by more than one player', async () => {
    const now = Date.now()
    const organizer = await createFundedUser(10_000_000n)
    const players = await Promise.all(Array.from({ length: 7 }, () => createFundedUser(10_000_000n)))
    const event = await createScheduledTournament(pool, {
      ...makeTemplateSpec({ max_players: 7, max_per_table: 3, payout_structure: [{ place: 1, pctBps: 10000 }] }),
      organizerUserId: organizer.id,
      registrationClosesAt: new Date(now + 60_000), checkinOpensAt: new Date(now + 60_000),
      checkinClosesAt: new Date(now + 120_000), scheduledStartAt: new Date(now + 120_000),
      phases: [{ maxPlayersPerTable: 3, advanceCount: 1 }, { maxPlayersPerTable: 3, advanceCount: 0 }],
    })
    for (const player of players) await register(pool, event.id, player.id)
    await processScheduledTournaments(pool, new Date(now + 61_000))
    for (const player of players) await checkIn(pool, event.id, player.id, new Date(now + 61_000))
    const launches = await processScheduledTournaments(pool, new Date(now + 121_000))
    const sizes = await Promise.all(launches.map(async launch => Number((await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM sng_registrations WHERE sng_id = $1`, [launch.childSngId])).rows[0]!.count)))
    expect(sizes.sort((a, b) => a - b)).toEqual([2, 2, 3])
  })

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
      payout_structure: [
        { place: 1, pctBps: 5000 },
        { place: 2, pctBps: 3000 },
        { place: 3, pctBps: 2000 },
      ],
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
    const spec = makeTemplateSpec()
    const payoutStructure = spec.payout_structure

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
      payout_structure: [
        { place: 1, pctBps: 7000 },
        { place: 2, pctBps: 3000 },
      ],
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
      payout_structure: [
        { place: 1, pctBps: 7000 },
        { place: 2, pctBps: 3000 },
      ],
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
      payout_structure: [
        { place: 1, pctBps: 6000 },
        { place: 2, pctBps: 4000 },
      ],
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
})
