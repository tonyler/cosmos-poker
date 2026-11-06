import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { pollOnce } from '../src/watcher.js'
import { getLastHeight, getWatcherHealth } from '../src/cursor.js'
import { noOpLock, silentLogger } from '../src/types.js'
import type { RpcAdapter, TxData, WatcherDeps } from '../src/types.js'

pg.types.setTypeParser(20, BigInt)

const DEPOSIT_ADDRESS = 'cosmos1deposit000000000000000000000000000000'
const SENDER = 'cosmos1sender000000000000000000000000000000'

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
  await pool.query(`UPDATE chain_cursor SET last_height = 0`)
})

function makeDeps(txsByHeight: Record<number, TxData[]>, chainHeight: number): WatcherDeps {
  const rpc: RpcAdapter = {
    getHeight: async () => chainHeight,
    getIncomingTxs: async (afterHeight, throughHeight) =>
      Object.entries(txsByHeight)
        .filter(([height]) => Number(height) > afterHeight && Number(height) <= throughHeight)
        .flatMap(([, txs]) => txs),
  }
  return {
    rpc,
    pool,
    lock: noOpLock,
    config: { depositAddress: DEPOSIT_ADDRESS, pollIntervalMs: 0 },
    log: silentLogger,
  }
}

function makeTx(hash: string, height: number, memo: string, amount: string): TxData {
  return {
    hash,
    code: 0,
    height,
    memo,
    messages: [
      {
        typeUrl: '/cosmos.bank.v1beta1.MsgSend',
        fromAddress: SENDER,
        toAddress: DEPOSIT_ADDRESS,
        amount: [{ denom: 'uatom', amount }],
      },
    ],
  }
}

describe('pollOnce', () => {
  it('returns 0 when already at chain height', async () => {
    await pool.query(`UPDATE chain_cursor SET last_height = 10`)
    const processed = await pollOnce(makeDeps({}, 10))
    expect(processed).toBe(0)
  })

  it('records a heartbeat on every poll, even when caught up', async () => {
    await pool.query(`UPDATE chain_cursor SET last_height = 10, polled_at = NULL`)
    await pollOnce(makeDeps({}, 10))
    const health = await getWatcherHealth(pool)
    expect(health).toMatchObject({ lastHeight: 10, chainHeight: 10, lagBlocks: 0 })
    expect(health!.polledAt).not.toBeNull()
  })

  it('advances cursor after processing blocks', async () => {
    const deps = makeDeps({ 1: [], 2: [], 3: [] }, 3)
    const processed = await pollOnce(deps)
    expect(processed).toBe(3)
    expect(await getLastHeight(pool)).toBe(3)
  })

  it('credits a matched deposit to the correct user', async () => {
    const user = await ledger.createUser(12345n)
    const memoCode = user.memo_code

    const tx = makeTx('TXHASH001', 1, memoCode, '5000000')
    const deps = makeDeps({ 1: [tx] }, 1)
    await pollOnce(deps)

    const balance = await ledger.getBalance(user.id)
    expect(balance).toBe(5_000_000n)
  })

  it('credits a deposit with no memo to the wallet account that sent it', async () => {
    const user = await ledger.createWalletUser(SENDER)
    await pollOnce(makeDeps({ 1: [makeTx('TXHASH0W1', 1, '', '3000000')] }, 1))
    expect(await ledger.getBalance(user.id)).toBe(3_000_000n)
    const { rows } = await pool.query(`SELECT 1 FROM unmatched_deposits WHERE txhash = 'TXHASH0W1'`)
    expect(rows).toHaveLength(0)
  })

  it('stores unmatched deposit when memo is unknown', async () => {
    const tx = makeTx('TXHASH002', 1, 'XXXXXX', '1000000')
    const deps = makeDeps({ 1: [tx] }, 1)
    await pollOnce(deps)

    const { rows } = await pool.query(`SELECT * FROM unmatched_deposits WHERE txhash = $1`, ['TXHASH002'])
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('pending')
    expect(BigInt(rows[0].amount_uatom)).toBe(1_000_000n)
  })

  it('stores unmatched deposit when memo is empty', async () => {
    const tx = makeTx('TXHASH003', 1, '', '1000000')
    const deps = makeDeps({ 1: [tx] }, 1)
    await pollOnce(deps)

    const { rows } = await pool.query(`SELECT * FROM unmatched_deposits WHERE txhash = $1`, ['TXHASH003'])
    expect(rows).toHaveLength(1)
  })

  it('is idempotent — replaying same heights does not double-credit', async () => {
    const user = await ledger.createUser(99999n)
    const tx = makeTx('TXHASH004', 1, user.memo_code, '2000000')
    const deps = makeDeps({ 1: [tx] }, 1)

    await pollOnce(deps)
    // reset cursor to replay
    await pool.query(`UPDATE chain_cursor SET last_height = 0`)
    await pollOnce(deps)

    const balance = await ledger.getBalance(user.id)
    expect(balance).toBe(2_000_000n) // NOT 4_000_000n
  })

  it('skips lock acquisition failure', async () => {
    const busyLock = { acquire: async () => false, renew: async () => {}, release: async () => {} }
    const deps = { ...makeDeps({}, 5), lock: busyLock }
    const processed = await pollOnce(deps)
    expect(processed).toBe(0)
    expect(await getLastHeight(pool)).toBe(0) // cursor unchanged
  })
})
