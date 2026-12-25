import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { createTemplate, createSngWithBuyIn, register, assignSeats, getSng, markEliminated, registerRoom, recordResults } from '../src/sng.js'
import { pausedGames, pausedGame, resolveGame } from '../src/review.js'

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
  for (const table of ['alerts', 'admin_actions', 'hand_histories', 'room_registry', 'sng_registrations']) await pool.query(`DELETE FROM ${table}`)
  await pool.query(`DELETE FROM sngs WHERE parent_id IS NOT NULL`)
  await pool.query(`DELETE FROM sngs`)
  await pool.query(`DELETE FROM sng_templates`)
  await pool.query(`DELETE FROM ledger_entries`)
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

const balance = (userId: string) => ledger.getBalance(userId)
const ledgerTotal = async () => BigInt((await pool.query(`SELECT COALESCE(SUM(amount_uatom), 0) AS t FROM ledger_entries`)).rows[0].t)
const roomStatus = async (tableId: string) => (await pool.query(`SELECT status FROM room_registry WHERE table_id = $1`, [tableId])).rows[0]?.status

/** A paid 3-player table, running, whose room the gateway had to pause. */
async function pausedTable(opts: { history?: boolean } = {}) {
  const users = [await fundedUser(), await fundedUser(), await fundedUser()]
  const table = await createSngWithBuyIn(pool, 1_000_000n, { maxPlayers: 3 })
  for (const u of users) await register(pool, table.id, u.id)
  const seats = await assignSeats(pool, table.id)
  await registerRoom(pool, table.id, table.id, { seats })
  await pool.query(`UPDATE room_registry SET status = 'needs_review' WHERE table_id = $1`, [table.id])
  const placements = seats.map((s, i) => ({ userId: s.user_id, place: i + 1 }))
  if (opts.history) {
    await pool.query(
      `INSERT INTO hand_histories (sng_id, table_id, event_log, final_state, placements) VALUES ($1, $1, '[]', '{}', $2)`,
      [table.id, JSON.stringify(placements)],
    )
  }
  await ledger.notify({ sngId: table.id, tableId: table.id, reason: 'table results could not be recorded' })
  return { table, users, placements }
}

describe('paused games', () => {
  it('settles a table from its hand history: pays the winner, closes its alert, logs who did it', async () => {
    const { table, placements } = await pausedTable({ history: true })
    const [game] = await pausedGames(pool)
    expect(game).toMatchObject({ id: table.id, kind: 'table', resolutions: ['settle', 'refund'] })

    const winner = placements[0]!.userId
    const before = await balance(winner)
    await resolveGame(pool, table.id, 'settle', 'tester')

    expect(await balance(winner)).toBe(before + 3_000_000n)
    expect((await getSng(pool, table.id))!.status).toBe('finished')
    expect(await roomStatus(table.id)).toBe('finished')
    expect(await pausedGames(pool)).toEqual([])
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM alerts WHERE resolved_at IS NULL`)).rows[0].n).toBe(0)
    expect((await pool.query(`SELECT operator, command FROM admin_actions`)).rows).toEqual([{ operator: 'tester', command: 'resolve settle' }])
    expect(await ledgerTotal()).toBe(0n)
  })

  it('restarts a table nobody has gone out of: the gateway deals it again', async () => {
    const { table } = await pausedTable()
    expect((await pausedGame(pool, table.id))!.resolutions).toEqual(['restart', 'refund'])
    await resolveGame(pool, table.id, 'restart', 'tester')
    expect(await roomStatus(table.id)).toBe('restart')
    expect((await getSng(pool, table.id))!.status).toBe('running')
    expect(await pausedGames(pool)).toEqual([])
  })

  it('does not restart a table someone already went out of', async () => {
    const { table, placements } = await pausedTable()
    await markEliminated(pool, table.id, placements[2]!.userId, 3)
    expect((await pausedGame(pool, table.id))!.resolutions).toEqual(['refund'])
    await expect(resolveGame(pool, table.id, 'restart', 'tester')).rejects.toMatchObject({ code: 'INVALID_RESOLUTION' })
  })

  it('refunds a table: everyone gets their buy-in back and its room closes', async () => {
    const { table, users } = await pausedTable()
    const before = await Promise.all(users.map(u => balance(u.id)))
    await resolveGame(pool, table.id, 'refund', 'tester')
    expect(await Promise.all(users.map(u => balance(u.id)))).toEqual(before.map(b => b + 1_000_000n))
    expect((await getSng(pool, table.id))!.status).toBe('cancelled')
    expect(await roomStatus(table.id)).toBe('cancelled')
    // A result arriving afterwards (the table played on) pays nothing.
    await recordResults(pool, table.id, users.map((u, i) => ({ userId: u.id, place: i + 1 })))
    expect(await ledgerTotal()).toBe(0n)
  })
})
