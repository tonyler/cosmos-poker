import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { createTemplate, createSngWithBuyIn, register, unregister, assignSeats, recordResults, getSng, markEliminated, unregisterAll, tablesToLaunch, registerRoom } from '../src/sng.js'
import { createTournament, tickTournaments } from '../src/tournament.js'
import { payoutSplit } from '../src/payouts.js'

pg.types.setTypeParser(20, BigInt)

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
  await pool.query(`DELETE FROM sng_registrations`)
  await pool.query(`DELETE FROM sngs WHERE parent_id IS NOT NULL`)
  await pool.query(`DELETE FROM sngs`)
  await pool.query(`DELETE FROM sng_templates`)
  await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id IS DISTINCT FROM 0)`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
  await createTemplate(pool, {
    name: 'Default', buyin_uatom: 1_000_000n, fee_uatom: 0n, max_players: 6, starting_chips: 1500,
    blind_structure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
  })
})

async function fundedUser(uatom = 10_000_000n) {
  const user = await ledger.createUser(BigInt(Math.floor(Math.random() * 1e14) + 1))
  const houseId = await ledger.getHouseUserId()
  await pool.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key) VALUES ($1, $2, 'deposit', $3), ($4, $5, 'deposit', $6)`,
    [user.id, String(uatom), `fund:${user.id}`, houseId, String(-uatom), `fund:${user.id}:house`],
  )
  return user
}

const soon = () => new Date(Date.now() + 60_000)
const later = () => new Date(Date.now() + 120_000)

async function tournamentWith(players: number, buyin = 1_000_000n) {
  const t = await createTournament(pool, buyin, soon())
  const users = []
  for (let i = 0; i < players; i++) {
    const user = await fundedUser()
    await register(pool, t.id, user.id)
    users.push(user)
  }
  return { t, users }
}

async function tables(tournamentId: string) {
  const { rows } = await pool.query<{ id: string; round: number; status: string }>(
    `SELECT id, round, status FROM sngs WHERE parent_id = $1 ORDER BY round, created_at, id`, [tournamentId],
  )
  return rows
}

/** Play a table to the end: seat it, then finish players in seat order. */
async function playOut(tableId: string): Promise<string> {
  const seats = await assignSeats(pool, tableId)
  await recordResults(pool, tableId, seats.map((s, i) => ({ userId: s.user_id, place: i + 1 })))
  return seats[0]!.user_id
}

describe('tournaments', () => {
  it('waits for the start time, then charges once and seats balanced tables', async () => {
    const { t, users } = await tournamentWith(13)
    const before = await ledger.getBalance(users[0]!.id)

    await tickTournaments(pool)
    expect((await getSng(pool, t.id))!.status).toBe('registering')
    expect(await tablesToLaunch(pool)).toEqual([])

    await tickTournaments(pool, { now: later() })
    await tickTournaments(pool, { now: later() })

    const seated = await tables(t.id)
    expect((await tablesToLaunch(pool)).sort()).toEqual(seated.map(x => x.id).sort())
    expect(seated.map(x => x.round)).toEqual([1, 1, 1])
    const { rows: sizes } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM sng_registrations WHERE sng_id = ANY($1::uuid[]) GROUP BY sng_id ORDER BY n`,
      [seated.map(x => x.id)],
    )
    expect(sizes.map(s => s.n)).toEqual([4, 4, 5])

    const detail = (await getSng(pool, t.id))!
    expect(detail.status).toBe('running')
    expect(detail.prize_pool_uatom).toBe(13_000_000n)
    expect(await ledger.getBalance(users[0]!.id)).toBe(before - 1_000_000n)
  })

  it('cancels without charging when fewer than two players registered', async () => {
    const { t, users } = await tournamentWith(1)
    const before = await ledger.getBalance(users[0]!.id)
    await tickTournaments(pool, { now: later() })
    expect((await getSng(pool, t.id))!.status).toBe('cancelled')
    expect(await ledger.getBalance(users[0]!.id)).toBe(before)
    expect(await tables(t.id)).toEqual([])
  })

  it('never starts early when it fills', async () => {
    const t = await createTournament(pool, 0n, soon())
    await pool.query(`UPDATE sng_templates SET max_players = 2 FROM sngs WHERE sngs.template_id = sng_templates.id AND sngs.id = $1`, [t.id])
    for (const user of [await fundedUser(), await fundedUser()]) {
      expect(await register(pool, t.id, user.id)).toEqual({ started: false })
    }
    expect((await getSng(pool, t.id))!.status).toBe('registering')
  })

  it('plays rounds to a final table, places everyone, and pays the pool exactly', async () => {
    const { t, users } = await tournamentWith(13)
    await tickTournaments(pool, { now: later() })

    const firstRound = await tables(t.id)
    const winners = []
    for (const table of firstRound) winners.push(await playOut(table.id))

    // Nothing advances until every table in the round is done.
    expect((await tables(t.id)).filter(x => x.round === 2)).toEqual([])
    await tickTournaments(pool)
    const final = (await tables(t.id)).filter(x => x.round === 2)
    expect(final).toHaveLength(1)

    const champion = await playOut(final[0]!.id)
    expect(winners).toContain(champion)
    await tickTournaments(pool)
    await tickTournaments(pool)

    const detail = (await getSng(pool, t.id))!
    expect(detail.status).toBe('finished')
    const places = detail.registrations.map(r => r.finish_place).sort((a, b) => a! - b!)
    expect(places).toEqual(Array.from({ length: 13 }, (_, i) => i + 1))
    expect(detail.registrations.find(r => r.finish_place === 1)!.user_id).toBe(champion)
    const paid = detail.registrations.reduce((sum, r) => sum + (r.payout_uatom ?? 0n), 0n)
    expect(paid).toBe(13_000_000n)
    // 13 players: three tables, a final of three, three places paid.
    const payout = (place: number) => detail.registrations.find(r => r.finish_place === place)!.payout_uatom
    expect([payout(1), payout(2), payout(3), payout(4)]).toEqual([6_500_000n, 3_900_000n, 2_600_000n, 0n])

    // Every entrant's money is accounted for: the books balance to zero.
    const { rows: [net] } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries WHERE ref_id = $1`, [t.id],
    )
    expect(BigInt(net!.total)).toBe(0n)
    expect(users).toHaveLength(13)
  })

  it('a table with six or fewer players is the final', async () => {
    const { t } = await tournamentWith(4)
    await tickTournaments(pool, { now: later() })
    const [only] = await tables(t.id)
    await playOut(only!.id)
    await tickTournaments(pool)
    expect((await getSng(pool, t.id))!.status).toBe('finished')
  })

  it('places players the moment they go out, by how long they lasted', async () => {
    const { t } = await tournamentWith(7)
    await tickTournaments(pool, { now: later() })
    const [a, b] = await tables(t.id)
    const seatsA = await assignSeats(pool, a!.id)
    const seatsB = await assignSeats(pool, b!.id)
    const place = async (userId: string) => (await getSng(pool, t.id))!.registrations.find(r => r.user_id === userId)!.finish_place

    // First out anywhere is last; then the next one out, on another table.
    await markEliminated(pool, a!.id, seatsA.at(-1)!.user_id, seatsA.length)
    expect(await place(seatsA.at(-1)!.user_id)).toBe(7)
    await markEliminated(pool, b!.id, seatsB.at(-1)!.user_id, seatsB.length)
    expect(await place(seatsB.at(-1)!.user_id)).toBe(6)
    // Repeated reports of the same bust change nothing.
    await markEliminated(pool, a!.id, seatsA.at(-1)!.user_id, seatsA.length)
    expect(await place(seatsA.at(-1)!.user_id)).toBe(7)
    // A table's winner is not out.
    await markEliminated(pool, a!.id, seatsA[0]!.user_id, 1)
    expect(await place(seatsA[0]!.user_id)).toBeNull()
  })

  it('does not block tables, but allows one tournament at a time', async () => {
    const { users } = await tournamentWith(2)
    const table = await createSngWithBuyIn(pool, 0n)
    await expect(register(pool, table.id, users[0]!.id)).resolves.toEqual({ started: false })
    const other = await createTournament(pool, 0n, soon())
    await expect(register(pool, other.id, users[1]!.id)).rejects.toMatchObject({ code: 'ACTIVE_TABLE' })
  })

  it('does not deal in players who self-excluded after registering', async () => {
    const { t, users } = await tournamentWith(3)
    await pool.query(`UPDATE users SET self_excluded_until = now() + interval '1 day' WHERE id = $1`, [users[2]!.id])
    const before = await ledger.getBalance(users[2]!.id)
    await tickTournaments(pool, { now: later() })
    const detail = (await getSng(pool, t.id))!
    expect(detail.prize_pool_uatom).toBe(2_000_000n)
    expect(await ledger.getBalance(users[2]!.id)).toBe(before)
  })

  it('unregisterAll leaves every game that has not started', async () => {
    const { t, users } = await tournamentWith(2)
    const table = await createSngWithBuyIn(pool, 0n)
    await register(pool, table.id, users[0]!.id)
    expect((await unregisterAll(pool, users[0]!.id)).sort()).toEqual([t.id, table.id].sort())
    expect((await getSng(pool, t.id))!.registrant_count).toBe(1)
  })

  it('lets a player leave before the start', async () => {
    const { t, users } = await tournamentWith(2)
    await unregister(pool, t.id, users[1]!.id)
    await tickTournaments(pool, { now: later() })
    expect((await getSng(pool, t.id))!.status).toBe('cancelled')
  })
})

describe('every field size pays exactly', () => {
  // An awkward buy-in, so every split has rounding to get right.
  const buyin = 1_234_567n

  /** Play every round to the end, finishing players in seat order. */
  async function playToTheEnd(tournamentId: string) {
    await tickTournaments(pool, { now: later() })
    for (let guard = 0; guard < 20; guard++) {
      if ((await getSng(pool, tournamentId))!.status === 'finished') return
      for (const table of await tables(tournamentId)) {
        if (table.status === 'starting') await playOut(table.id)
      }
      await tickTournaments(pool)
    }
    throw new Error('tournament did not finish')
  }

  it.each(Array.from({ length: 35 }, (_, i) => i + 2))('%i players', async (players) => {
    const { t, users } = await tournamentWith(players, buyin)
    await playToTheEnd(t.id)

    const detail = (await getSng(pool, t.id))!
    const pool_ = buyin * BigInt(players)
    expect(detail.prize_pool_uatom).toBe(pool_)

    // Everyone gets exactly one place, 1..n.
    const byPlace = [...detail.registrations].sort((a, b) => a.finish_place! - b.finish_place!)
    expect(byPlace.map(r => r.finish_place)).toEqual(Array.from({ length: players }, (_, i) => i + 1))

    // Each paid place gets its split, rounded down; first place gets the rest.
    const split = payoutSplit(players)
    const expected = byPlace.map((_, i) => {
      const spec = split.find(s => s.place === i + 1)
      return spec ? (pool_ * BigInt(spec.pctBps)) / 10000n : 0n
    })
    expected[0]! += pool_ - expected.reduce((a, b) => a + b, 0n)
    expect(byPlace.map(r => r.payout_uatom ?? 0n)).toEqual(expected)

    // Each player was charged once and holds exactly start - buy-in + payout.
    for (const r of byPlace) {
      expect(await ledger.getBalance(r.user_id)).toBe(10_000_000n - buyin + (r.payout_uatom ?? 0n))
    }
    // The house neither gains nor loses, and the tournament's entries net to zero.
    const { rows: [net] } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries WHERE ref_id = $1`, [t.id],
    )
    expect(BigInt(net!.total)).toBe(0n)
    const houseId = await ledger.getHouseUserId()
    const { rows: [house] } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total FROM ledger_entries
       WHERE user_id = $1 AND ref_id = ANY($2::text[])`,
      [houseId, [t.id, ...(await tables(t.id)).map(x => x.id)]],
    )
    expect(BigInt(house!.total)).toBe(0n)
    expect(users).toHaveLength(players)
  }, 60_000)
})

describe('launching tables', () => {
  it('a seated table is launched until its room is recorded, and a repeat keeps the first config', async () => {
    const { t } = await tournamentWith(2)
    await tickTournaments(pool, { now: later() })
    const [table] = await tables(t.id)

    // A crash right after seating: running, but no room recorded yet.
    await assignSeats(pool, table!.id)
    expect(await tablesToLaunch(pool)).toContain(table!.id)

    expect(await registerRoom(pool, table!.id, table!.id, { buttonSeat: 0 })).toEqual({ created: true, config: { buttonSeat: 0 } })
    expect(await registerRoom(pool, table!.id, table!.id, { buttonSeat: 1 })).toEqual({ created: false, config: { buttonSeat: 0 } })
    expect(await tablesToLaunch(pool)).not.toContain(table!.id)
  })
})

describe('payoutSplit', () => {
  const places = (players: number) => payoutSplit(players).map(p => p.pctBps)
  it('pays everyone who reaches the final, up to three places', () => {
    expect(places(2)).toEqual([10000])
    expect(places(3)).toEqual([10000])
    expect(places(6)).toEqual([6500, 3500])
    expect(places(12)).toEqual([6500, 3500]) // two tables, heads-up final
    expect(places(13)).toEqual([5000, 3000, 2000])
    expect(places(36)).toEqual([5000, 3000, 2000])
  })
})

describe('table conflicts during a tournament', () => {
  it('a player still in a running tournament cannot join a table; once out, they can', async () => {
    const { t, users } = await tournamentWith(7)
    await tickTournaments(pool, { now: later() })
    const [a] = await tables(t.id)
    const seats = await assignSeats(pool, a!.id)
    const table = await createSngWithBuyIn(pool, 0n)
    const alive = users.find(u => !seats.some(s => s.user_id === u.id))!
    await expect(register(pool, table.id, alive.id)).rejects.toMatchObject({ code: 'ACTIVE_TABLE', message: 'You are still in a tournament' })

    const out = seats.at(-1)!.user_id
    await markEliminated(pool, a!.id, out, seats.length)
    await expect(register(pool, table.id, out)).resolves.toEqual({ started: false })
  })
})

describe('starting a tournament', () => {
  it('releases its players from tables that have not started, so they are never dealt in twice', async () => {
    const { t, users } = await tournamentWith(3)
    const table = await createSngWithBuyIn(pool, 0n, { maxPlayers: 3 })
    await register(pool, table.id, users[0]!.id)
    const outsider = await fundedUser()
    await register(pool, table.id, outsider.id)

    await tickTournaments(pool, { now: later() })
    const detail = (await getSng(pool, table.id))!
    expect(detail.registrations.filter(r => !r.unregistered_at).map(r => r.user_id)).toEqual([outsider.id])
    expect((await getSng(pool, t.id))!.status).toBe('running')
  })
})

describe('registering', () => {
  it('a player who left a game before it started can join it again', async () => {
    const [a, b, c] = [await fundedUser(), await fundedUser(), await fundedUser()]
    const table = await createSngWithBuyIn(pool, 1_000_000n, { maxPlayers: 3 })
    await register(pool, table.id, a.id)
    await register(pool, table.id, b.id)
    await unregister(pool, table.id, a.id)
    await expect(register(pool, table.id, a.id)).resolves.toEqual({ started: false })
    // Charged once when the table fills.
    const before = await ledger.getBalance(a.id)
    await expect(register(pool, table.id, c.id)).resolves.toEqual({ started: true })
    expect(await ledger.getBalance(a.id)).toBe(before - 1_000_000n)
  })
})
