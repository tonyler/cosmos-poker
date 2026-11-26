import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import { toBech32, fromHex } from '@cosmjs/encoding'
import * as ledger from '@poker/ledger'
import { requestWithdrawal, WithdrawalError } from '../src/withdrawals.js'

pg.types.setTypeParser(20, BigInt)

// Valid bech32 addresses (correct checksums computed from real bytes)
const TEST_BYTES = fromHex('b0a17d29e19b84bf1d17e3b2b34f09c7c0bbdbb4')
const VALID_ADDR = toBech32('cosmos', TEST_BYTES)
const OSMO_ADDR = toBech32('osmo', TEST_BYTES)

const DEFAULT_CONFIG = {
  minWithdrawalUatom: 1_000_000,
  withdrawalFeeUatom: 2_500,
  maxPendingPerUser: 3,
}

let pool: pg.Pool

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  pool = new pg.Pool({ connectionString: databaseUrl })
  ledger.init({ connectionString: databaseUrl })
})

afterAll(async () => {
  await pool.end()
  await ledger.close()
})

beforeEach(async () => {
  await pool.query(`DELETE FROM withdrawals`)
  await pool.query(`DELETE FROM ledger_entries`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
  // unmatched_deposits also references users
  await pool.query(`DELETE FROM unmatched_deposits`)
})

async function createFundedUser(uatom: bigint) {
  const user = await ledger.createUser(BigInt(Math.floor(Math.random() * 1e15)))
  const houseId = await ledger.getHouseUserId()
  await ledger.post([
    { user_id: user.id, amount_uatom: uatom, reason: 'deposit', ref_type: null, ref_id: null, idempotency_key: `test:fund:${user.id}` },
    { user_id: houseId, amount_uatom: -uatom, reason: 'deposit', ref_type: null, ref_id: null, idempotency_key: `test:fund:${user.id}:house` },
  ])
  return user
}

describe('requestWithdrawal — validation', () => {
  it('rejects invalid bech32 address', async () => {
    const user = await createFundedUser(5_000_000n)
    await expect(
      requestWithdrawal(pool, user.id, 1_000_000n, 'not-an-address', DEFAULT_CONFIG),
    ).rejects.toThrow(WithdrawalError)
    await expect(
      requestWithdrawal(pool, user.id, 1_000_000n, 'not-an-address', DEFAULT_CONFIG),
    ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' })
  })

  it('rejects non-cosmos prefix (wrong chain)', async () => {
    const user = await createFundedUser(5_000_000n)
    await expect(
      requestWithdrawal(pool, user.id, 1_000_000n, OSMO_ADDR, DEFAULT_CONFIG),
    ).rejects.toMatchObject({ code: 'WRONG_PREFIX' })
  })

  it('rejects amount below minimum', async () => {
    const user = await createFundedUser(5_000_000n)
    await expect(
      requestWithdrawal(pool, user.id, 999_999n, VALID_ADDR, DEFAULT_CONFIG),
    ).rejects.toMatchObject({ code: 'BELOW_MIN' })
  })
})

describe('requestWithdrawal — DB checks', () => {
  it('a wallet account withdraws only to its own wallet', async () => {
    const user = await ledger.createWalletUser(VALID_ADDR)
    const houseId = await ledger.getHouseUserId()
    await ledger.post([
      { user_id: user.id, amount_uatom: 5_000_000n, reason: 'deposit', idempotency_key: `w:${user.id}` },
      { user_id: houseId, amount_uatom: -5_000_000n, reason: 'deposit', idempotency_key: `w:${user.id}:h` },
    ])
    const elsewhere = 'cosmos1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5lzv7xu'
    expect(elsewhere).not.toBe(VALID_ADDR)
    await expect(requestWithdrawal(pool, user.id, 1_000_000n, elsewhere, DEFAULT_CONFIG)).rejects.toMatchObject({ code: 'NOT_OWN_WALLET' })
    await expect(requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_CONFIG)).resolves.toMatchObject({ status: 'requested' })
  })

  it('rejects when balance is insufficient — no row and no ledger entries created', async () => {
    const user = await createFundedUser(500_000n) // less than min

    await expect(
      requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_CONFIG),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' })

    const { rows: wRows } = await pool.query(`SELECT * FROM withdrawals WHERE user_id = $1`, [user.id])
    expect(wRows).toHaveLength(0)
    // Balance unchanged
    expect(await ledger.getBalance(user.id)).toBe(500_000n)
  })

  it('rejects when user has too many pending withdrawals', async () => {
    const user = await createFundedUser(20_000_000n)
    const cfg = { ...DEFAULT_CONFIG, maxPendingPerUser: 2 }

    await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, cfg)
    await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, cfg)

    await expect(
      requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, cfg),
    ).rejects.toMatchObject({ code: 'TOO_MANY_PENDING' })
  })
})

describe('requestWithdrawal — happy path', () => {
  it('creates the withdrawal row and two ledger entries; the house pays the chain fee', async () => {
    const initialBalance = 5_000_000n
    const user = await createFundedUser(initialBalance)

    const w = await requestWithdrawal(pool, user.id, 2_000_000n, VALID_ADDR, DEFAULT_CONFIG)

    expect(w.status).toBe('requested')
    expect(w.amount_uatom).toBe(2_000_000n)
    expect(w.fee_uatom).toBe(2_500n)
    expect(w.net_uatom).toBe(2_000_000n) // user receives the full amount
    expect(w.to_address).toBe(VALID_ADDR)

    // User balance drops by the amount; the fee is debited from the house
    const balance = await ledger.getBalance(user.id)
    expect(balance).toBe(initialBalance - 2_000_000n)

    // Exactly two ledger entries for this withdrawal
    const { rows: entries } = await pool.query(
      `SELECT * FROM ledger_entries WHERE ref_type = 'withdrawal_id' AND ref_id = $1`,
      [w.id],
    )
    expect(entries).toHaveLength(2)
    const userEntry = entries.find((e: any) => e.user_id === user.id)
    expect(userEntry).toBeDefined()
    expect(BigInt(userEntry.amount_uatom)).toBe(-2_000_000n)
    expect(userEntry.reason).toBe('withdrawal')
  })
})

describe('withdrawal', () => {
  it('returns the original request for a repeated idempotency key without another debit', async () => {
    const user = await createFundedUser(5_000_000n)
    const key = '93ef03ef-8d50-4d8a-b7a9-22c8a6cc1d18'

    const first = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_CONFIG, key)
    const retry = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_CONFIG, key)

    expect(retry.id).toBe(first.id)
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
    const { rows } = await pool.query(
      `SELECT id FROM withdrawals WHERE user_id = $1 AND idempotency_key = $2`,
      [user.id, key],
    )
    expect(rows).toHaveLength(1)
  })

  it('is idempotent — the idempotency_key prevents double-debit on ledger replay', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_CONFIG)

    // Simulate replaying the ledger post by calling ledger.post with same keys
    const houseId = await ledger.getHouseUserId()
    const result = await ledger.post([
      { user_id: user.id, amount_uatom: -1_000_000n, reason: 'withdrawal', ref_type: 'withdrawal_id', ref_id: w.id, idempotency_key: `withdrawal:${w.id}` },
      { user_id: houseId, amount_uatom: 2_500n, reason: 'withdrawal_gas', ref_type: 'withdrawal_id', ref_id: w.id, idempotency_key: `withdrawal_gas:${w.id}` },
    ])
    // Returns existing entries, balance unchanged
    expect(result).toHaveLength(2)
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n) // not 3_000_000n
  })
})

describe('requestWithdrawal — one per UTC day', () => {
  const DAILY = { ...DEFAULT_CONFIG, maxPerDay: 1 }

  it('refuses a second withdrawal the same day, with nothing debited', async () => {
    const user = await createFundedUser(5_000_000n)
    await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, crypto.randomUUID())
    await expect(requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, crypto.randomUUID()))
      .rejects.toMatchObject({ code: 'DAILY_LIMIT_REACHED' })
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
  })

  it('a retry of the same request still returns the original withdrawal', async () => {
    const user = await createFundedUser(5_000_000n)
    const key = crypto.randomUUID()
    const first = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, key)
    const again = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, key)
    expect(again.id).toBe(first.id)
  })

  it('two requests at the same moment: exactly one goes through', async () => {
    const user = await createFundedUser(5_000_000n)
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, crypto.randomUUID())),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const { rows } = await pool.query(`SELECT 1 FROM withdrawals WHERE user_id = $1`, [user.id])
    expect(rows).toHaveLength(1)
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
  })

  it('yesterday\'s withdrawal does not count', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, crypto.randomUUID())
    await pool.query(`UPDATE withdrawals SET created_at = now() - interval '1 day' WHERE id = $1`, [w.id])
    await expect(requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DAILY, crypto.randomUUID())).resolves.toBeTruthy()
  })
})
