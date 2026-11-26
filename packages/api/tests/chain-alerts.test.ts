import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import { alertChainProblems, defaultChainAlertLimits } from '../src/chain-alerts.js'
import { runSolvencyCheck } from '../src/solvency-cron.js'

pg.types.setTypeParser(20, BigInt)

let pool: pg.Pool
let userId: string
let polledBefore: Date | null
const limits = defaultChainAlertLimits(60_000)
const silent = { info: () => {}, warn: () => {}, error: () => {} }
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000)

/** A solvency check that just succeeded, so only the case under test is open. */
async function freshSolvency() {
  const balancedPool = {
    query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ total: 0n }] })
      .mockResolvedValueOnce({ rows: [{ total: 0n }] }),
  }
  await runSolvencyCheck(balancedPool as any, { getBalance: async () => 0n }, 'cosmos1x', 0n, silent, async () => {})
}

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: inject('databaseUrl') })
  // Other suites share this database: put the watcher heartbeat back afterwards.
  polledBefore = (await pool.query(`SELECT polled_at FROM chain_cursor WHERE id = 1`)).rows[0].polled_at
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (telegram_id, memo_code) VALUES (777000111, 'ALERTS') RETURNING id`,
  )
  userId = u.id
})

afterAll(async () => {
  await pool.query(`DELETE FROM withdrawals WHERE user_id = $1`, [userId])
  await pool.query(`DELETE FROM users WHERE id = $1`, [userId])
  await pool.query(`UPDATE chain_cursor SET polled_at = $1`, [polledBefore])
  await pool.end()
})

beforeEach(async () => {
  await pool.query(`DELETE FROM withdrawals WHERE user_id = $1`, [userId])
  await pool.query(`UPDATE chain_cursor SET polled_at = now()`)
  await freshSolvency()
})

async function withdrawal(status: string, createdMinutesAgo: number) {
  await pool.query(
    `INSERT INTO withdrawals (user_id, amount_uatom, fee_uatom, net_uatom, to_address, status, idempotency_key, created_at, updated_at)
     VALUES ($1, 1000000, 2500, 1000000, 'cosmos1dest', $2, gen_random_uuid()::text, $3, $3)`,
    [userId, status, minutesAgo(createdMinutesAgo)],
  )
}

describe('chain alerts', () => {
  it('stays quiet when everything moves', async () => {
    const notify = vi.fn(async () => {})
    await withdrawal('requested', 1)
    expect(await alertChainProblems(pool, limits, new Set(), notify)).toEqual(new Set())
    expect(notify).not.toHaveBeenCalled()
  })

  it('a stalled deposit watcher alerts once, and again only after it recovered', async () => {
    const notify = vi.fn(async () => {})
    await pool.query(`UPDATE chain_cursor SET polled_at = $1`, [minutesAgo(4)])
    let open = await alertChainProblems(pool, limits, new Set(), notify)
    open = await alertChainProblems(pool, limits, open, notify)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0]![0]).toMatchObject({ reason: 'deposit watcher stalled' })

    await pool.query(`UPDATE chain_cursor SET polled_at = now()`)
    open = await alertChainProblems(pool, limits, open, notify)
    expect(open).toEqual(new Set())
    await pool.query(`UPDATE chain_cursor SET polled_at = $1`, [minutesAgo(4)])
    await alertChainProblems(pool, limits, open, notify)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('a withdrawal nobody sends, or one sent but unsettled, alerts', async () => {
    const notify = vi.fn(async () => {})
    await withdrawal('requested', 11)
    await withdrawal('broadcast', 31)
    await withdrawal('broadcast', 5)
    await alertChainProblems(pool, limits, new Set(), notify)
    expect(notify).toHaveBeenCalledWith({
      reason: 'withdrawals not moving',
      info: '1 waiting to be sent, 1 sent but unsettled',
    })
  })

  it('confirmed and failed withdrawals never alert, however old', async () => {
    const notify = vi.fn(async () => {})
    await withdrawal('confirmed', 600)
    await withdrawal('failed', 600)
    await alertChainProblems(pool, limits, new Set(), notify)
    expect(notify).not.toHaveBeenCalled()
  })

  it('a solvency check that stopped producing results alerts', async () => {
    const notify = vi.fn(async () => {})
    await alertChainProblems(pool, limits, new Set(), notify, new Date(Date.now() + 4 * 60_000))
    expect(notify.mock.calls.map((c) => (c as any)[0].reason)).toContain('solvency check not running')
  })
})
