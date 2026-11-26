import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { notify } from '@poker/ledger'
import { extractDeposits, depositIdempotencyKey, firstSender, unreadAmount } from './decoder.js'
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
 * Read up to one block behind the head. The node indexes a block's txs after
 * it commits it, so a search that includes the newest block can miss a
 * deposit in it, and the cursor would then move past it for good.
 */
const SETTLED_BLOCKS = 1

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
    const settledHeight = chainHeight - SETTLED_BLOCKS
    const lastHeight = await getLastHeight(pool)
    if (lastHeight >= settledHeight) {
      await recordPoll(pool, lastHeight, chainHeight)
      return 0
    }

    // One indexed search for transfers to the custody wallet, bounded by the
    // durable cursor. If the indexer is unavailable this throws and the cursor
    // stays put.
    const txs = await rpc.getIncomingTxs(lastHeight, settledHeight, config.depositAddress)
    for (const tx of txs) {
      const deposits = extractDeposits(tx, config.depositAddress, log, config.denom)
      for (const deposit of deposits) await processDeposit(deposit, tx.height, pool, log)
      // Money that reached us in a form the decoder can't read is kept as
      // unmatched for a person to credit, never dropped.
      const unread = unreadAmount(tx, config.depositAddress, deposits, config.denom)
      if (unread > 0n) {
        const deposit = {
          txhash: tx.hash, msgIndex: -1, subIndex: 0,
          fromAddress: firstSender(tx, config.depositAddress), amount: unread, memo: tx.memo,
        }
        await keepUnmatched(deposit, tx.height, pool, log, 'incoming transfer the watcher cannot read')
      }
    }
    await lock.renew()
    // Advance only after every credit/unmatched record is committed. Replaying
    // an interval after a crash is harmless: inserts use idempotency keys.
    await recordPoll(pool, settledHeight, chainHeight)
    return settledHeight - lastHeight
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
    await keepUnmatched(deposit, height, pool, log, 'deposit matched no account')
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

/** Store a deposit nobody was credited for and alert once (not on replays). */
async function keepUnmatched(
  deposit: Deposit,
  height: number,
  pool: Pool,
  log: Logger,
  reason: string,
): Promise<void> {
  const amount = String(deposit.amount)
  const isNew = await insertUnmatched(pool, deposit, height)
  log.warn({ txhash: deposit.txhash, memo: deposit.memo, amount }, `${reason}: stored as unmatched`)
  if (isNew) await notify({ reason, txhash: deposit.txhash, amountUatom: amount })
}
