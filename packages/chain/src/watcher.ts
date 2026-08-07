import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { extractDeposits, depositIdempotencyKey } from './decoder.js'
import { getLastHeight, advanceCursor } from './cursor.js'
import { insertUnmatched } from './unmatched.js'
import { updateStatus } from './status.js'
import type { Deposit, Lock, Logger, RpcAdapter, WatcherConfig } from './types.js'

export interface WatcherDeps {
  rpc: RpcAdapter
  pool: Pool
  lock: Lock
  config: WatcherConfig
  log: Logger
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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
    const lastHeight = await getLastHeight(pool)

    updateStatus({
      lastHeight,
      chainHeight,
      lagBlocks: chainHeight - lastHeight,
      lastPollAt: new Date(),
    })

    if (lastHeight >= chainHeight) return 0

    let from = lastHeight + 1
    while (from <= chainHeight) {
      const to = Math.min(from + config.batchSize - 1, chainHeight)

      for (let h = from; h <= to; h++) {
        await processHeight(h, deps)
        await lock.renew() // keep the lock alive during backfill
        processed++
      }

      from = to + 1
      if (from <= chainHeight) await sleep(config.batchDelayMs)
    }
  } finally {
    await lock.release()
  }

  return processed
}

// ─── Internal ────────────────────────────────────────────────────────────────

async function processHeight(height: number, deps: WatcherDeps): Promise<void> {
  const { rpc, pool, config, log } = deps
  const txs = await rpc.getTxsAtHeight(height)

  for (const tx of txs) {
    const deposits = extractDeposits(tx, config.depositAddress, log)
    for (const deposit of deposits) {
      await processDeposit(deposit, height, pool, log)
    }
  }

  // Cursor advances ONLY after all deposits at this height are committed.
  // A crash before this point is safe: idempotency makes the replay harmless.
  await advanceCursor(pool, height)
}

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
