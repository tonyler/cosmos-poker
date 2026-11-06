import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { insertUnmatched, resolveUnmatched } from '../src/unmatched.js'
import type { Deposit } from '../src/types.js'

pg.types.setTypeParser(20, BigInt)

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
  await pool.query(`DELETE FROM unmatched_deposits`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
})

function makeDeposit(overrides: Partial<Deposit> = {}): Deposit {
  return {
    txhash: 'TXHASHUNMATCHED001',
    msgIndex: 0,
    subIndex: 0,
    fromAddress: 'cosmos1sender000000000000000000000000000000',
    amount: 3_000_000n,
    memo: '',
    ...overrides,
  }
}

describe('insertUnmatched', () => {
  it('inserts a row', async () => {
    const deposit = makeDeposit()
    await insertUnmatched(pool, deposit, 50)

    const { rows } = await pool.query(`SELECT * FROM unmatched_deposits WHERE txhash = $1`, [deposit.txhash])
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('pending')
    expect(BigInt(rows[0].amount_uatom)).toBe(3_000_000n)
  })

  it('is idempotent on duplicate (txhash, msg_index, sub_index)', async () => {
    const deposit = makeDeposit()
    await insertUnmatched(pool, deposit, 50)
    await insertUnmatched(pool, deposit, 50) // second call — ON CONFLICT DO NOTHING

    const { rows } = await pool.query(`SELECT * FROM unmatched_deposits`)
    expect(rows).toHaveLength(1)
  })
})

describe('resolveUnmatched', () => {
  it('credits the user and marks the row resolved', async () => {
    const user = await ledger.createUser(77777n)
    const deposit = makeDeposit({ txhash: 'TXHASHRESOLVEME001' })
    await insertUnmatched(pool, deposit, 60)

    const { rows: [row] } = await pool.query(
      `SELECT id FROM unmatched_deposits WHERE txhash = $1`,
      ['TXHASHRESOLVEME001'],
    )

    await resolveUnmatched(pool, row.id, user.id)

    const balance = await ledger.getBalance(user.id)
    expect(balance).toBe(3_000_000n)

    const { rows: [updated] } = await pool.query(
      `SELECT status, resolved_user_id FROM unmatched_deposits WHERE id = $1`,
      [row.id],
    )
    expect(updated.status).toBe('resolved')
    expect(updated.resolved_user_id).toBe(user.id)
  })

  it('is idempotent — calling twice does not double-credit', async () => {
    const user = await ledger.createUser(88888n)
    const deposit = makeDeposit({ txhash: 'TXHASHRESOLVEME002' })
    await insertUnmatched(pool, deposit, 61)

    const { rows: [row] } = await pool.query(
      `SELECT id FROM unmatched_deposits WHERE txhash = $1`,
      ['TXHASHRESOLVEME002'],
    )

    await resolveUnmatched(pool, row.id, user.id)
    await resolveUnmatched(pool, row.id, user.id) // second call

    const balance = await ledger.getBalance(user.id)
    expect(balance).toBe(3_000_000n) // NOT 6_000_000n
  })

  it('throws if unmatched id does not exist', async () => {
    await expect(resolveUnmatched(pool, 999999, 'some-user-id')).rejects.toThrow('not found')
  })
})
