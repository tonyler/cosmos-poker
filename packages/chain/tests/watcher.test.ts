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
  await pool.query(`DELETE FROM alerts`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
  await pool.query(`UPDATE chain_cursor SET last_height = 0`)
})

/** `settledHeight` is the last block the watcher may read; the chain head is one past it. */
function makeDeps(txsByHeight: Record<number, TxData[]>, settledHeight: number): WatcherDeps {
  const rpc: RpcAdapter = {
    getHeight: async () => settledHeight + 1,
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
    expect(health).toMatchObject({ lastHeight: 10, chainHeight: 11, lagBlocks: 1 })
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

  it('leaves the newest block for the next poll', async () => {
    const user = await ledger.createUser(4242n)
    const deps = makeDeps({ 6: [makeTx('TXHEAD', 6, user.memo_code, '1000000')] }, 5)
    expect(await pollOnce(deps)).toBe(5)
    expect(await getLastHeight(pool)).toBe(5)
    expect(await ledger.getBalance(user.id)).toBe(0n)

    await pollOnce(makeDeps({ 6: [makeTx('TXHEAD', 6, user.memo_code, '1000000')] }, 6))
    expect(await ledger.getBalance(user.id)).toBe(1_000_000n)
  })

  it('keeps a transfer it cannot read as unmatched, with an alert', async () => {
    // e.g. IBC: the money arrives through MsgRecvPacket, not a MsgSend.
    const tx: TxData = {
      hash: 'TXIBC', code: 0, height: 1, memo: '',
      messages: [{ typeUrl: '/ibc.core.channel.v1.MsgRecvPacket' }],
      transfers: [{ sender: 'cosmos1escrow', recipient: DEPOSIT_ADDRESS, amount: '7000000uatom' }],
    }
    await pollOnce(makeDeps({ 1: [tx] }, 1))

    const { rows } = await pool.query(`SELECT * FROM unmatched_deposits WHERE txhash = 'TXIBC'`)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ msg_index: -1, from_address: 'cosmos1escrow', status: 'pending' })
    expect(BigInt(rows[0].amount_uatom)).toBe(7_000_000n)
    const { rows: alerts } = await pool.query(`SELECT reason, detail FROM alerts`)
    expect(alerts).toEqual([{
      reason: 'incoming transfer the watcher cannot read',
      detail: { txhash: 'TXIBC', amountUatom: '7000000' },
    }])
  })

  it('credits the MsgSend and keeps only the unread rest of the same tx', async () => {
    const user = await ledger.createUser(5151n)
    const tx: TxData = {
      ...makeTx('TXMIXED', 1, user.memo_code, '1000000'),
      transfers: [
        { sender: SENDER, recipient: DEPOSIT_ADDRESS, amount: '1000000uatom' },
        { sender: 'cosmos1granter', recipient: DEPOSIT_ADDRESS, amount: '2000000uatom,5ibc/ABC' },
        { sender: SENDER, recipient: 'cosmos1someoneelse', amount: '9000000uatom' },
      ],
    }
    await pollOnce(makeDeps({ 1: [tx] }, 1))

    expect(await ledger.getBalance(user.id)).toBe(1_000_000n)
    const { rows } = await pool.query(`SELECT amount_uatom FROM unmatched_deposits WHERE txhash = 'TXMIXED'`)
    expect(rows.map((r) => BigInt(r.amount_uatom))).toEqual([2_000_000n])
  })

  it('adds nothing when the events match what it credited', async () => {
    const user = await ledger.createUser(6161n)
    const tx: TxData = {
      ...makeTx('TXPLAIN', 1, user.memo_code, '1000000'),
      transfers: [{ sender: SENDER, recipient: DEPOSIT_ADDRESS, amount: '1000000uatom' }],
    }
    await pollOnce(makeDeps({ 1: [tx] }, 1))
    expect(await ledger.getBalance(user.id)).toBe(1_000_000n)
    const { rows } = await pool.query(`SELECT 1 FROM unmatched_deposits UNION ALL SELECT 1 FROM alerts`)
    expect(rows).toHaveLength(0)
  })

  it('alerts once for a deposit that matched no account, even on replay', async () => {
    const deps = makeDeps({ 1: [makeTx('TXNOBODY', 1, 'NOBODY', '1000000')] }, 1)
    await pollOnce(deps)
    await pool.query(`UPDATE chain_cursor SET last_height = 0`)
    await pollOnce(deps)
    const { rows } = await pool.query(`SELECT reason, detail FROM alerts`)
    expect(rows).toEqual([{
      reason: 'deposit matched no account',
      detail: { txhash: 'TXNOBODY', amountUatom: '1000000' },
    }])
  })
})
