import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest'
import pg from 'pg'
import * as ledger from '../packages/ledger/src/index.js'
import { requestWithdrawal, insertUnmatched } from '../packages/chain/src/index.js'

// Valid bech32 cosmos address (same bytes as chain withdrawal tests, precomputed)
const TEST_COSMOS_ADDR = 'cosmos1kzsh620pnwzt78ghuwetxncfclqthka5h7kg0x'
import type { ChainChecker } from './admin.js'
import {
  resolveWithdrawalDidNotLand,
  resolveWithdrawalLanded,
  resolveUnmatchedDeposit,
  listNeedsReview,
  showWithdrawal,
  listUnmatched,
  logAdminAction,
} from './admin.js'

// ── Pool & setup ──────────────────────────────────────────────────────────────

let pool: pg.Pool
let databaseUrl: string

beforeAll(async () => {
  databaseUrl = inject('adminDatabaseUrl')
  pg.types.setTypeParser(20, BigInt)
  pool = new pg.Pool({ connectionString: databaseUrl })
  ledger.init({ connectionString: databaseUrl })
})

afterAll(async () => {
  await ledger.close()
  await pool.end()
})

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createTestUser(telegramId: bigint) {
  return ledger.createUser(telegramId)
}

async function depositFunds(userId: string, amount: bigint) {
  const houseId = await ledger.getHouseUserId()
  await ledger.post([
    { user_id: userId, amount_uatom: amount, reason: 'deposit', ref_type: null, ref_id: null, idempotency_key: `test-deposit:${userId}:${amount}:${Date.now()}` },
    { user_id: houseId, amount_uatom: -amount, reason: 'deposit', ref_type: null, ref_id: null, idempotency_key: `test-deposit-house:${userId}:${amount}:${Date.now()}` },
  ])
}

async function createNeedsReviewWithdrawal(userId: string, amount: bigint) {
  const w = await requestWithdrawal(pool, userId, amount, TEST_COSMOS_ADDR, {
    minWithdrawalUatom: 1_000,
    withdrawalFeeUatom: 500,
    maxPendingPerUser: 5,
  })
  await pool.query(`UPDATE withdrawals SET status = 'needs_review', failure_reason = 'test' WHERE id = $1`, [w.id])
  return w
}

function mockChecker(found: boolean, code: number | undefined): ChainChecker {
  return { checkTx: vi.fn().mockResolvedValue({ found, code }) }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('resolve-withdrawal --did-not-land', () => {
  it('posts exactly one refund entry for the user', async () => {
    const user = await createTestUser(BigInt(100_001 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const balanceBefore = await ledger.getBalance(user.id)

    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)
    // Balance already debited at request time
    const balanceAfterRequest = await ledger.getBalance(user.id)
    expect(balanceAfterRequest).toBe(balanceBefore - 10_000n)

    await resolveWithdrawalDidNotLand(pool, w.id)

    const balanceAfterRefund = await ledger.getBalance(user.id)
    expect(balanceAfterRefund).toBe(balanceBefore) // fully restored
  })

  it('is idempotent on re-run (double refund is a no-op)', async () => {
    const user = await createTestUser(BigInt(100_002 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    await resolveWithdrawalDidNotLand(pool, w.id)
    const balanceAfterFirst = await ledger.getBalance(user.id)

    // Second call: row is now 'failed' — should still succeed (idempotent) without double-crediting
    await resolveWithdrawalDidNotLand(pool, w.id)
    const balanceAfterSecond = await ledger.getBalance(user.id)

    expect(balanceAfterSecond).toBe(balanceAfterFirst) // no double credit
  })

  it('refuses when chain shows the tx landed (code=0)', async () => {
    const user = await createTestUser(BigInt(100_003 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)
    // Give the row a txhash so chain check is triggered
    await pool.query(`UPDATE withdrawals SET txhash = 'FAKEHASH' WHERE id = $1`, [w.id])

    const checker = mockChecker(true, 0) // tx found, code 0 = success

    await expect(resolveWithdrawalDidNotLand(pool, w.id, checker)).rejects.toThrow(/contradicts --did-not-land/)
  })
})

describe('resolve-withdrawal --landed', () => {
  it('marks confirmed and records the txhash', async () => {
    const user = await createTestUser(BigInt(100_004 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    const checker = mockChecker(true, 0) // tx found, code 0 = success
    await resolveWithdrawalLanded(pool, w.id, 'REAL_TXHASH', checker)

    const { rows } = await pool.query(`SELECT status, txhash FROM withdrawals WHERE id = $1`, [w.id])
    expect(rows[0].status).toBe('confirmed')
    expect(rows[0].txhash).toBe('REAL_TXHASH')
  })

  it('refuses when tx not found on chain', async () => {
    const user = await createTestUser(BigInt(100_005 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    const checker = mockChecker(false, undefined) // tx not found

    await expect(resolveWithdrawalLanded(pool, w.id, 'MISSING_HASH', checker)).rejects.toThrow(/not found on chain/)
  })

  it('refuses when tx has non-zero code (failed)', async () => {
    const user = await createTestUser(BigInt(100_006 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    const checker = mockChecker(true, 5) // tx found but failed

    await expect(resolveWithdrawalLanded(pool, w.id, 'FAILED_HASH', checker)).rejects.toThrow(/code=5/)
  })
})

describe('resolve-unmatched', () => {
  async function makeUnmatched(amount: bigint) {
    const uniqueHash = `TEST${Date.now()}${Math.random()}`
    await insertUnmatched(
      pool,
      { txhash: uniqueHash, msgIndex: 0, subIndex: 0, fromAddress: 'cosmos1from000', amount, memo: 'WRONG' },
      1000,
    )
    const { rows } = await pool.query(
      `SELECT id FROM unmatched_deposits WHERE txhash = $1`,
      [uniqueHash],
    )
    return rows[0].id as number
  }

  it('credits the user once', async () => {
    const user = await createTestUser(BigInt(200_001 + Math.floor(Math.random() * 1_000_000)))
    const unmatchedId = await makeUnmatched(5_000_000n)
    const balanceBefore = await ledger.getBalance(user.id)

    await resolveUnmatchedDeposit(pool, unmatchedId, String(user.telegram_id))

    const balanceAfter = await ledger.getBalance(user.id)
    expect(balanceAfter - balanceBefore).toBe(5_000_000n)
  })

  it('is idempotent — second call is a no-op', async () => {
    const user = await createTestUser(BigInt(200_002 + Math.floor(Math.random() * 1_000_000)))
    const unmatchedId = await makeUnmatched(3_000_000n)

    await resolveUnmatchedDeposit(pool, unmatchedId, String(user.telegram_id))
    const balanceAfterFirst = await ledger.getBalance(user.id)

    await resolveUnmatchedDeposit(pool, unmatchedId, String(user.telegram_id))
    const balanceAfterSecond = await ledger.getBalance(user.id)

    expect(balanceAfterSecond).toBe(balanceAfterFirst) // no double credit
  })
})

describe('read-only commands do not mutate', () => {
  it('listNeedsReview writes no admin_actions', async () => {
    const { rows: before } = await pool.query(`SELECT COUNT(*) AS cnt FROM admin_actions`)
    await listNeedsReview(pool)
    const { rows: after } = await pool.query(`SELECT COUNT(*) AS cnt FROM admin_actions`)
    expect(after[0].cnt).toBe(before[0].cnt)
  })

  it('showWithdrawal writes no admin_actions', async () => {
    const user = await createTestUser(BigInt(300_001 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    const { rows: before } = await pool.query(`SELECT COUNT(*) AS cnt FROM admin_actions`)
    await showWithdrawal(pool, w.id) // no chain checker
    const { rows: after } = await pool.query(`SELECT COUNT(*) AS cnt FROM admin_actions`)
    expect(after[0].cnt).toBe(before[0].cnt)
  })

  it('listUnmatched writes no admin_actions', async () => {
    const { rows: before } = await pool.query(`SELECT COUNT(*) AS cnt FROM admin_actions`)
    await listUnmatched(pool)
    const { rows: after } = await pool.query(`SELECT COUNT(*) AS cnt FROM admin_actions`)
    expect(after[0].cnt).toBe(before[0].cnt)
  })
})

describe('admin_actions audit log', () => {
  it('resolve-withdrawal --did-not-land writes an admin_action row', async () => {
    const user = await createTestUser(BigInt(400_001 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    await resolveWithdrawalDidNotLand(pool, w.id)

    const { rows } = await pool.query(
      `SELECT * FROM admin_actions WHERE target_id = $1`,
      [w.id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].command).toBe('resolve-withdrawal --did-not-land')
    expect(rows[0].target_type).toBe('withdrawal')
  })

  it('resolve-withdrawal --landed writes an admin_action row', async () => {
    const user = await createTestUser(BigInt(400_002 + Math.floor(Math.random() * 1_000_000)))
    await depositFunds(user.id, 50_000n)
    const w = await createNeedsReviewWithdrawal(user.id, 10_000n)

    await resolveWithdrawalLanded(pool, w.id, 'TXHASH_AUDIT', mockChecker(true, 0))

    const { rows } = await pool.query(
      `SELECT * FROM admin_actions WHERE target_id = $1`,
      [w.id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].command).toBe('resolve-withdrawal --landed')
    expect(rows[0].detail).toMatchObject({ txhash: 'TXHASH_AUDIT' })
  })

  it('resolve-unmatched writes an admin_action row', async () => {
    const user = await createTestUser(BigInt(400_003 + Math.floor(Math.random() * 1_000_000)))
    const uniqueHash = `AUDIT${Date.now()}`
    await insertUnmatched(
      pool,
      { txhash: uniqueHash, msgIndex: 0, subIndex: 0, fromAddress: 'cosmos1from', amount: 1_000n, memo: '' },
      999,
    )
    const { rows: dRows } = await pool.query(`SELECT id FROM unmatched_deposits WHERE txhash = $1`, [uniqueHash])
    const depId = dRows[0].id

    await resolveUnmatchedDeposit(pool, depId, String(user.telegram_id))

    const { rows } = await pool.query(
      `SELECT * FROM admin_actions WHERE target_id = $1`,
      [String(depId)],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].command).toBe('resolve-unmatched')
  })

  it('logAdminAction persists operator and detail', async () => {
    await logAdminAction(pool, 'test-command', 'test-type', 'test-id', { key: 'value' })
    const { rows } = await pool.query(
      `SELECT * FROM admin_actions WHERE command = 'test-command' AND target_id = 'test-id'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].detail).toMatchObject({ key: 'value' })
    expect(rows[0].operator).toBeTruthy()
  })
})
