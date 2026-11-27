import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import {
  createMatch,
  listOpenMatches,
  getMatch,
  joinMatch,
  cancelMatch,
  recordResult,
  activeChessConflict,
  isParticipant,
  getActiveMatchId,
  ChessMatchError,
} from '../src/index.js'
import type { TimeControl } from '../src/index.js'

pg.types.setTypeParser(20, BigInt)

const DEFAULT_TC: TimeControl = { initialTimeMs: 180_000, incrementMs: 2_000 }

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
  await pool.query(`DELETE FROM chess_histories`)
  await pool.query(`DELETE FROM room_registry WHERE game_type = 'chess'`)
  await pool.query(`DELETE FROM chess_matches`)
  await pool.query(`DELETE FROM ledger_entries`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
})

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createFundedUser(uatom: bigint) {
  const telegramId = BigInt(Math.floor(Math.random() * 1e14) + 1)
  const user = await ledger.createUser(telegramId)
  const houseId = await ledger.getHouseUserId()
  const idemKey = `test:fund:${user.id}`
  await pool.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
     VALUES ($1, $2, 'deposit', null, null, $3), ($4, $5, 'deposit', null, null, $6)`,
    [user.id, String(uatom), idemKey, houseId, String(-uatom), `${idemKey}:house`],
  )
  return user
}

// ── createMatch ───────────────────────────────────────────────────────────────

describe('createMatch', () => {
  it('creates an open match', async () => {
    const creator = await createFundedUser(1_000_000n)
    const { id } = await createMatch(pool, creator.id, 500_000n, DEFAULT_TC)
    const match = await getMatch(pool, id)
    expect(match).not.toBeNull()
    expect(match!.status).toBe('open')
    expect(match!.creator_id).toBe(creator.id)
    expect(match!.buyin_uatom).toBe(500_000n)
    expect(match!.time_control).toEqual(DEFAULT_TC)
  })

  it('rejects negative buy-in', async () => {
    const creator = await createFundedUser(1_000_000n)
    await expect(createMatch(pool, creator.id, -1n, DEFAULT_TC))
      .rejects.toThrow(ChessMatchError)
  })
})

// ── listOpenMatches ───────────────────────────────────────────────────────────

describe('listOpenMatches', () => {
  it('returns only open matches', async () => {
    const creator = await createFundedUser(0n)
    const creator2 = await createFundedUser(0n)
    await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await createMatch(pool, creator2.id, 0n, DEFAULT_TC)
    const open = await listOpenMatches(pool)
    expect(open.length).toBeGreaterThanOrEqual(2)
    expect(open.every(m => m.status === 'open')).toBe(true)
  })
})

// ── joinMatch ─────────────────────────────────────────────────────────────────

describe('joinMatch (free match)', () => {
  it('second player starts the match and assigns colors', async () => {
    const creator = await createFundedUser(0n)
    const joiner  = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)

    const result = await joinMatch(pool, id, joiner.id)
    expect(result.started).toBe(true)
    if (!result.started) return

    expect([creator.id, joiner.id]).toContain(result.whiteUserId)
    expect([creator.id, joiner.id]).toContain(result.blackUserId)
    expect(result.whiteUserId).not.toBe(result.blackUserId)
    expect(result.config.matchId).toBe(id)
    expect(result.config.timeControlInitialMs).toBe(DEFAULT_TC.initialTimeMs)

    const match = await getMatch(pool, id)
    expect(match!.status).toBe('running')
    expect(match!.joiner_id).toBe(joiner.id)
  })

  it('creator cannot join their own match', async () => {
    const creator = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await expect(joinMatch(pool, id, creator.id))
      .rejects.toThrow(ChessMatchError)
  })

  it('third player cannot join a full match', async () => {
    const c = await createFundedUser(0n)
    const j1 = await createFundedUser(0n)
    const j2 = await createFundedUser(0n)
    const { id } = await createMatch(pool, c.id, 0n, DEFAULT_TC)
    await joinMatch(pool, id, j1.id)
    await expect(joinMatch(pool, id, j2.id))
      .rejects.toThrow(ChessMatchError)
  })
})

describe('joinMatch (paid match)', () => {
  it('debits both players on start', async () => {
    const buyin = 1_000_000n
    const creator = await createFundedUser(buyin * 2n)
    const joiner  = await createFundedUser(buyin * 2n)
    const { id } = await createMatch(pool, creator.id, buyin, DEFAULT_TC)

    const result = await joinMatch(pool, id, joiner.id)
    expect(result.started).toBe(true)

    const creatorBal = await ledger.getBalance(creator.id)
    const joinerBal  = await ledger.getBalance(joiner.id)
    expect(creatorBal).toBe(buyin)   // 2*buyin deposited, 1*buyin debited
    expect(joinerBal).toBe(buyin)
  })

  it('rejects join if joiner has insufficient balance', async () => {
    const buyin = 1_000_000n
    const creator = await createFundedUser(buyin)
    const joiner  = await createFundedUser(buyin / 2n)  // not enough
    const { id } = await createMatch(pool, creator.id, buyin, DEFAULT_TC)
    await expect(joinMatch(pool, id, joiner.id))
      .rejects.toThrow(ChessMatchError)
  })
})

// ── cancelMatch ───────────────────────────────────────────────────────────────

describe('cancelMatch', () => {
  it('creator can cancel an open match', async () => {
    const creator = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await cancelMatch(pool, id, creator.id)
    const match = await getMatch(pool, id)
    expect(match!.status).toBe('cancelled')
  })

  it('non-creator cannot cancel', async () => {
    const creator  = await createFundedUser(0n)
    const intruder = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await expect(cancelMatch(pool, id, intruder.id))
      .rejects.toThrow(ChessMatchError)
  })

  it('cannot cancel a running match', async () => {
    const creator = await createFundedUser(0n)
    const joiner  = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await joinMatch(pool, id, joiner.id)
    await expect(cancelMatch(pool, id, creator.id))
      .rejects.toThrow(ChessMatchError)
  })

  it('cancel is idempotent', async () => {
    const creator = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await cancelMatch(pool, id, creator.id)
    await cancelMatch(pool, id, creator.id)  // no throw
    const match = await getMatch(pool, id)
    expect(match!.status).toBe('cancelled')
  })
})

// ── recordResult ──────────────────────────────────────────────────────────────

describe('recordResult (free match — no money)', () => {
  it('marks match as finished with winner', async () => {
    const creator = await createFundedUser(0n)
    const joiner  = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    const r = await joinMatch(pool, id, joiner.id)
    expect(r.started).toBe(true)
    if (!r.started) return

    await recordResult(pool, id, 'white', r.whiteUserId)
    const match = await getMatch(pool, id)
    expect(match!.status).toBe('finished')
    expect(match!.result).toBe('white')
    expect(match!.winner_id).toBe(r.whiteUserId)
  })

  it('marks match as draw', async () => {
    const creator = await createFundedUser(0n)
    const joiner  = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await joinMatch(pool, id, joiner.id)
    await recordResult(pool, id, 'draw', null)
    const match = await getMatch(pool, id)
    expect(match!.status).toBe('finished')
    expect(match!.result).toBe('draw')
    expect(match!.winner_id).toBeNull()
  })

  it('recordResult is idempotent', async () => {
    const creator = await createFundedUser(0n)
    const joiner  = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    const r = await joinMatch(pool, id, joiner.id)
    if (!r.started) return
    await recordResult(pool, id, 'white', r.whiteUserId)
    await recordResult(pool, id, 'white', r.whiteUserId)  // no throw
  })
})

describe('recordResult (paid match — ledger)', () => {
  it('winner gets full prize pool', async () => {
    const buyin = 1_000_000n
    const creator = await createFundedUser(buyin * 2n)
    const joiner  = await createFundedUser(buyin * 2n)
    const { id } = await createMatch(pool, creator.id, buyin, DEFAULT_TC)
    const r = await joinMatch(pool, id, joiner.id)
    expect(r.started).toBe(true)
    if (!r.started) return

    await recordResult(pool, id, 'white', r.whiteUserId)

    const winnerBal = await ledger.getBalance(r.whiteUserId)
    const loserBal  = await ledger.getBalance(r.blackUserId)
    // Winner: deposited 2*buyin, paid buyin, received 2*buyin = 3*buyin total
    expect(winnerBal).toBe(buyin * 3n)
    // Loser: deposited 2*buyin, paid buyin = 1*buyin left
    expect(loserBal).toBe(buyin)
  })

  it('draw splits prize pool evenly', async () => {
    const buyin = 1_000_000n
    const creator = await createFundedUser(buyin * 2n)
    const joiner  = await createFundedUser(buyin * 2n)
    const { id } = await createMatch(pool, creator.id, buyin, DEFAULT_TC)
    await joinMatch(pool, id, joiner.id)
    await recordResult(pool, id, 'draw', null)

    const creatorBal = await ledger.getBalance(creator.id)
    const joinerBal  = await ledger.getBalance(joiner.id)
    // Each: deposited 2*buyin, paid buyin, received buyin back = 2*buyin
    expect(creatorBal).toBe(buyin * 2n)
    expect(joinerBal).toBe(buyin * 2n)
  })

  it('ledger sums to zero (solvency)', async () => {
    const buyin = 500_000n
    const creator = await createFundedUser(buyin * 2n)
    const joiner  = await createFundedUser(buyin * 2n)
    const { id } = await createMatch(pool, creator.id, buyin, DEFAULT_TC)
    const r = await joinMatch(pool, id, joiner.id)
    if (!r.started) return
    await recordResult(pool, id, 'black', r.blackUserId)

    const { totalLedger } = await ledger.checkSolvency()
    expect(totalLedger).toBe(0n)
  })
})

// ── helpers ───────────────────────────────────────────────────────────────────

describe('activeChessConflict', () => {
  it('detects conflict when user has open match', async () => {
    const user = await createFundedUser(0n)
    const { id } = await createMatch(pool, user.id, 0n, DEFAULT_TC)
    const conflict = await activeChessConflict(pool, user.id)
    expect(conflict).not.toBeNull()
  })

  it('no conflict when excepted', async () => {
    const user = await createFundedUser(0n)
    const { id } = await createMatch(pool, user.id, 0n, DEFAULT_TC)
    const conflict = await activeChessConflict(pool, user.id, id)
    expect(conflict).toBeNull()
  })
})

describe('isParticipant', () => {
  it('creator is a participant', async () => {
    const creator = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    expect(await isParticipant(pool, id, creator.id)).toBe(true)
  })

  it('joiner is a participant after joining', async () => {
    const creator = await createFundedUser(0n)
    const joiner  = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    await joinMatch(pool, id, joiner.id)
    expect(await isParticipant(pool, id, joiner.id)).toBe(true)
  })

  it('stranger is not a participant', async () => {
    const creator  = await createFundedUser(0n)
    const stranger = await createFundedUser(0n)
    const { id } = await createMatch(pool, creator.id, 0n, DEFAULT_TC)
    expect(await isParticipant(pool, id, stranger.id)).toBe(false)
  })
})

describe('getActiveMatchId', () => {
  it('returns match id for user with open match', async () => {
    const user = await createFundedUser(0n)
    const { id } = await createMatch(pool, user.id, 0n, DEFAULT_TC)
    expect(await getActiveMatchId(pool, user.id)).toBe(id)
  })

  it('returns null for user with no match', async () => {
    const user = await createFundedUser(0n)
    expect(await getActiveMatchId(pool, user.id)).toBeNull()
  })
})
