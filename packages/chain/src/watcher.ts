import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { extractDeposits, depositIdempotencyKey } from './decoder.js'
import { insertUnmatched } from './unmatched.js'
import { getLastHeight, recordPoll } from './cursor.js'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Deposit, Lock, Logger, RpcAdapter, WatcherConfig } from './types.js'

export interface WatcherDeps {
  rpc: RpcAdapter
  pool: Pool
  lock: Lock
  config: WatcherConfig
  log: Logger
}

const MAX_BACKOFF_MS = 60_000

/**
 * Poll forever. Runs for the process lifetime; tests use pollOnce().
 * On errors the delay doubles per consecutive failure, capped at a minute.
 */
export async function runWatcher(deps: WatcherDeps): Promise<never> {
  let failures = 0
  while (true) {
    try {
      await pollOnce(deps)
      failures = 0
    } catch (e) {
      failures++
      deps.log.error({ err: e, failures }, 'Watcher poll failed; retrying')
    }
    const delay = failures === 0
      ? deps.config.pollIntervalMs
      : Math.min(MAX_BACKOFF_MS, deps.config.pollIntervalMs * 2 ** failures)
    await sleep(delay)
  }
}

/**
 * One poll: credit every deposit between the cursor and the chain head, then
 * advance the cursor. Returns the number of blocks covered.
 */
export async function pollOnce(deps: WatcherDeps): Promise<number> {
  const { rpc, pool, lock, config, log } = deps

  const acquired = await lock.acquire()
  if (!acquired) {
    log.warn({}, 'Could not acquire watcher lock — another instance is running, skipping poll')
    return 0
  }

  try {
    const chainHeight = await rpc.getHeight()
    const lastHeight = await getLastHeight(pool)
    if (lastHeight >= chainHeight) {
      await recordPoll(pool, lastHeight, chainHeight)
      return 0
    }

    // One indexed search for transfers to the custody wallet, bounded by the
    // durable cursor. If the indexer is unavailable this throws and the cursor
    // stays put.
    const txs = await rpc.getIncomingTxs(lastHeight, chainHeight, config.depositAddress)
    for (const tx of txs) {
      const deposits = extractDeposits(tx, config.depositAddress, log, config.denom)
      for (const deposit of deposits) await processDeposit(deposit, tx.height, pool, log)
    }
    await lock.renew()
    // Advance only after every credit/unmatched record is committed. Replaying
    // an interval after a crash is harmless: inserts use idempotency keys.
    await recordPoll(pool, chainHeight, chainHeight)
    return chainHeight - lastHeight
  } finally {
    await lock.release()
  }
}

// ─── Internal ────────────────────────────────────────────────────────────────

async function processDeposit(
  deposit: Deposit,
  height: number,
  pool: Pool,
  log: Logger,
): Promise<void> {
  // The memo names the account. A deposit from a wallet that signs in to the
  // web app is that wallet's own, even with no (or a mistyped) memo.
  const memoCode = deposit.memo.trim().toUpperCase()
  const user = (memoCode ? await ledger.getUserByMemoCode(memoCode) : null)
    ?? (deposit.fromAddress ? await ledger.getUserByWalletAddress(deposit.fromAddress) : null)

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
