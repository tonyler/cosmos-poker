import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { extractDeposits, depositIdempotencyKey } from './decoder.js'
import { insertUnmatched } from './unmatched.js'
import { updateStatus } from './status.js'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Deposit, Lock, Logger, RpcAdapter, WatcherConfig } from './types.js'

export interface WatcherDeps {
  rpc: RpcAdapter
  pool: Pool
  lock: Lock
  config: WatcherConfig
  log: Logger
}

/**
 * Infinite poll loop. Never resolves. Designed to run for the process lifetime.
 * Use pollOnce() in tests.
 */
export async function runWatcher(deps: WatcherDeps): Promise<never> {
  while (true) {
    try {
      await pollOnce(deps)
    } catch (e) {
      deps.log.error({ err: e }, 'Watcher poll failed — will retry after back-off')
      await sleep(deps.config.pollIntervalMs * 3) // extra back-off on unexpected errors
      continue
    }
    await sleep(deps.config.pollIntervalMs)
  }
}

/**
 * Single poll iteration. Exported for testing.
 * Returns the number of blocks processed in this iteration.
 */
export async function pollOnce(deps: WatcherDeps): Promise<number> {
  const { rpc, pool, lock, config, log } = deps

  const acquired = await lock.acquire()
  if (!acquired) {
    log.warn({}, 'Could not acquire watcher lock — another instance is running, skipping poll')
    return 0
  }

  let processed = 0
  try {
    const chainHeight = await rpc.getHeight()
    const { rows: cursorRows } = await pool.query<{ last_height: string }>(
      'SELECT last_height FROM chain_cursor WHERE id = 1',
    )
    if (!cursorRows[0]) throw new Error('chain_cursor not initialised — run migrations')
    const lastHeight = Number(cursorRows[0].last_height)

    updateStatus({
      lastHeight,
      chainHeight,
      lagBlocks: chainHeight - lastHeight,
      lastPollAt: new Date(),
    })

    if (lastHeight >= chainHeight) return 0

    // Fast path: ask the transaction index only for transfers addressed to the
    // custody wallet, bounded by our durable cursor. This replaces one RPC
    // search per block while preserving the same crash-safe cursor contract.
    // If the indexer is unavailable, this throws and the cursor is not moved.
    const txs = await rpc.getIncomingTxs(lastHeight, chainHeight, config.depositAddress)
    for (const tx of txs) {
      const deposits = extractDeposits(tx, config.depositAddress, log, config.denom)
      for (const deposit of deposits) await processDeposit(deposit, tx.height, pool, log)
    }
    await lock.renew()
    // Advance only after every matching credit/unmatched record is committed.
    // Replaying this interval after a crash is harmless: all inserts use
    // deterministic idempotency keys.
    await pool.query(
      'UPDATE chain_cursor SET last_height = $1, updated_at = now() WHERE id = 1',
      [chainHeight],
    )
    processed = chainHeight - lastHeight
  } finally {
    await lock.release()
  }

  return processed
}

// ─── Internal ────────────────────────────────────────────────────────────────

async function processDeposit(
  deposit: Deposit,
  height: number,
  pool: Pool,
  log: Logger,
): Promise<void> {
  const memoCode = deposit.memo.trim().toUpperCase()
  const user = memoCode ? await ledger.getUserByMemoCode(memoCode) : null

  if (!user) {
    await insertUnmatched(pool, deposit, height)
    log.warn(
      { txhash: deposit.txhash, memo: deposit.memo, amount: String(deposit.amount) },
      'No user matched memo — stored as unmatched',
    )
    return
  }

  const houseId = await ledger.getHouseUserId()
  const ikey = depositIdempotencyKey(deposit.txhash, deposit.msgIndex, deposit.subIndex)

  await ledger.post([
    {
      user_id: user.id,
      amount_uatom: deposit.amount,
      reason: 'deposit',
      ref_type: 'txhash',
      ref_id: deposit.txhash,
      idempotency_key: ikey,
    },
    {
      user_id: houseId,
      amount_uatom: -deposit.amount,
      reason: 'deposit',
      ref_type: 'txhash',
      ref_id: deposit.txhash,
      idempotency_key: `${ikey}:house`,
    },
  ])

  log.info(
    { txhash: deposit.txhash, user: user.id, amount: String(deposit.amount) },
    'Deposit credited',
  )
}
