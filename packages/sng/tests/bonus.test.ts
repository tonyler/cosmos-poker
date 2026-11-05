import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { createTemplate, createSngWithBuyIn, register, unregister, assignSeats, recordResults, cancelSng, splitBonus } from '../src/sng.js'

pg.types.setTypeParser(20, BigInt)

let pool: pg.Pool
const ATOM = 1_000_000n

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
  for (const table of ['hand_histories', 'room_registry', 'sng_registrations']) await pool.query(`DELETE FROM ${table}`)
  await pool.query(`DELETE FROM sngs WHERE parent_id IS NOT NULL`)
  await pool.query(`DELETE FROM sngs`)
  await pool.query(`DELETE FROM sng_templates`)
  await pool.query(`DELETE FROM ledger_entries`)
  await pool.query(`DELETE FROM users WHERE telegram_id != 0`)
  await createTemplate(pool, {
    name: 'Default', buyin_uatom: ATOM, fee_uatom: 0n, max_players: 6, starting_chips: 1500,
    blind_structure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
  })
})

/** A new player: the 10 ATOM welcome bonus, plus `cash` deposited. */
async function player(cash = 0n) {
  const user = await ledger.createUser(BigInt(Math.floor(Math.random() * 1e14) + 1))
  await ledger.grantWelcomeBonus(user.id)
  if (cash > 0n) {
    const houseId = await ledger.getHouseUserId()
    await ledger.post([
      { user_id: user.id, amount_uatom: cash, reason: 'deposit', idempotency_key: `dep:${user.id}` },
      { user_id: houseId, amount_uatom: -cash, reason: 'deposit', idempotency_key: `dep:${user.id}:house` },
    ])
  }
  return user.id
}

/** Without the bonus: only deposited cash. */
async function cashOnly(cash: bigint) {
  const user = await ledger.createUser(BigInt(Math.floor(Math.random() * 1e14) + 1))
  const houseId = await ledger.getHouseUserId()
  await ledger.post([
    { user_id: user.id, amount_uatom: cash, reason: 'deposit', idempotency_key: `dep:${user.id}` },
    { user_id: houseId, amount_uatom: -cash, reason: 'deposit', idempotency_key: `dep:${user.id}:house` },
  ])
  return user.id
}

/** A 1 ATOM heads-up between a and b; `winner` takes it. */
async function headsUp(a: string, b: string, winner: string) {
  const table = await createSngWithBuyIn(pool, ATOM, { maxPlayers: 2 })
  await register(pool, table.id, a)
  await register(pool, table.id, b)
  await assignSeats(pool, table.id)
  await recordResults(pool, table.id, [{ userId: winner, place: 1 }, { userId: winner === a ? b : a, place: 2 }])
  return table.id
}

const pockets = (userId: string) => ledger.getPockets(userId)
const withdrawable = (userId: string) => ledger.getWithdrawableBalance(userId)
async function pocketTotals() {
  const { rows } = await pool.query<{ pocket: string; total: bigint }>(`SELECT pocket, SUM(amount_uatom)::bigint AS total FROM ledger_entries GROUP BY pocket ORDER BY pocket`)
  return Object.fromEntries(rows.map(r => [r.pocket, r.total]))
}

describe('the welcome bonus', () => {
  it('can be played but not withdrawn', async () => {
    const p = await player()
    expect(await pockets(p)).toEqual({ cash: 0n, bonus: 10n * ATOM })
    expect(await ledger.getAvailableBalance(p)).toBe(10n * ATOM)
    expect(await withdrawable(p)).toBe(0n)
  })

  it('pays buy-ins first, so deposits stay withdrawable', async () => {
    const a = await player(5n * ATOM)
    const b = await player()
    await headsUp(a, b, b)
    expect(await pockets(a)).toEqual({ cash: 5n * ATOM, bonus: 9n * ATOM })
    expect(await withdrawable(a)).toBe(5n * ATOM)
  })

  it('cannot be moved between accounts and withdrawn (chip dumping)', async () => {
    // Ten accounts dump their bonus into one by losing heads-up on purpose.
    const collector = await player()
    for (let i = 0; i < 10; i++) {
      const sybil = await player()
      for (let j = 0; j < 10; j++) await headsUp(collector, sybil, collector)
    }
    expect((await pockets(collector)).bonus).toBe(110n * ATOM)
    expect(await withdrawable(collector)).toBe(0n)
  })

  it('winning against real money pays real money', async () => {
    const depositor = await cashOnly(5n * ATOM)
    const newcomer = await player()
    await headsUp(depositor, newcomer, newcomer)
    // The pool was 1 ATOM of cash and 1 of bonus: the newcomer won the cash.
    expect(await pockets(newcomer)).toEqual({ cash: ATOM, bonus: 10n * ATOM })
    expect(await withdrawable(newcomer)).toBe(ATOM)
    // And the other way round: the depositor gets back cash, and bonus.
    await headsUp(depositor, newcomer, depositor)
    expect(await pockets(depositor)).toEqual({ cash: 4n * ATOM, bonus: ATOM })
  })

  it('a refunded game gives each pocket back exactly', async () => {
    const a = await player(5n * ATOM)
    const b = await cashOnly(5n * ATOM)
    const table = await createSngWithBuyIn(pool, ATOM, { maxPlayers: 2 })
    await register(pool, table.id, a)
    await register(pool, table.id, b)
    expect(await pockets(a)).toEqual({ cash: 5n * ATOM, bonus: 9n * ATOM })
    await cancelSng(pool, table.id, 'test', true)
    expect(await pockets(a)).toEqual({ cash: 5n * ATOM, bonus: 10n * ATOM })
    expect(await pockets(b)).toEqual({ cash: 5n * ATOM, bonus: 0n })
  })

  it('an open registration holds cash only where the bonus cannot cover it', async () => {
    const a = await cashOnly(5n * ATOM)
    const table = await createSngWithBuyIn(pool, ATOM, { maxPlayers: 3 })
    await register(pool, table.id, a)
    expect(await withdrawable(a)).toBe(4n * ATOM)
    const b = await player(5n * ATOM)
    await register(pool, table.id, b)
    expect(await withdrawable(b)).toBe(5n * ATOM)
  })

  it('cash and bonus each balance to zero across everyone', async () => {
    const players = [await player(3n * ATOM), await player(), await cashOnly(2n * ATOM), await player()]
    for (let i = 0; i < players.length; i++) {
      await headsUp(players[i]!, players[(i + 1) % players.length]!, players[i % 2 === 0 ? i : (i + 1) % players.length]!)
    }
    expect(await pocketTotals()).toEqual({ bonus: 0n, cash: 0n })
  })
})

describe('registering', () => {
  it('a player who left a game before it started can join it again', async () => {
    const [a, b, c] = [await player(), await player(), await player()]
    const table = await createSngWithBuyIn(pool, ATOM, { maxPlayers: 3 })
    await register(pool, table.id, a)
    await register(pool, table.id, b)
    await unregister(pool, table.id, a)
    await expect(register(pool, table.id, a)).resolves.toEqual({ started: false })
    // The rejoined player is charged once when the table fills.
    await expect(register(pool, table.id, c)).resolves.toEqual({ started: true })
    expect(await pockets(a)).toEqual({ cash: 0n, bonus: 9n * ATOM })
  })
})

describe('splitBonus', () => {
  it('adds up to the pool bonus exactly and never exceeds a payout', () => {
    for (const [pool, bonus, amounts] of [
      [10n, 7n, [7n, 3n]], [3n, 3n, [2n, 1n]], [1_000_001n, 333_333n, [650_001n, 350_000n]], [7n, 6n, [4n, 2n, 1n]],
    ] as [bigint, bigint, bigint[]][]) {
      const payouts = new Map(amounts.map((a, i) => [`p${i}`, a]))
      const shares = splitBonus(payouts, pool, bonus)
      expect([...shares.values()].reduce((s, x) => s + x, 0n)).toBe(bonus)
      for (const [uid, share] of shares) expect(share <= payouts.get(uid)!).toBe(true)
    }
  })
})
