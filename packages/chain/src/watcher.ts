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
  const rawMemo = deposit.memo.trim().toUpperCase()

  // Join codes use memo "J<6-char-code>" (7 chars). Memo codes are exactly 6
  // chars, so there is no ambiguity. Try join code path first.
  if (rawMemo.length === 7 && rawMemo.startsWith('J')) {
    const joinCode = rawMemo.slice(1) // strip the "J" prefix
    const handled = await processJoinDeposit(deposit, joinCode, height, pool, log)
    if (handled) return
    // If not handled (code not found/expired), fall through to unmatched.
    await keepUnmatched(deposit, height, pool, log, 'join code not found or expired')
    return
  }

  // Standard path: memo is a user's memo_code or deposit is from their wallet.
  const user = (rawMemo ? await ledger.getUserByMemoCode(rawMemo) : null)
    ?? (deposit.fromAddress ? await ledger.getUserByWalletAddress(deposit.fromAddress) : null)

  if (!user) {
    await keepUnmatched(deposit, height, pool, log, 'deposit matched no account')
    return
  }

  await creditUser(deposit, user.id, pool, log)
}

/** Handle a deposit whose memo is "J<joinCode>".
 * Credits the user's ledger and marks the join request confirmed.
 * Returns true if the join code was found, false if it should be unmatched. */
async function processJoinDeposit(
  deposit: Deposit,
  joinCode: string,
  height: number,
  pool: Pool,
  log: Logger,
): Promise<boolean> {
  // Look up the pending join request directly (no cross-package dep)
  const { rows: [req] } = await pool.query<{
    id: string; sng_id: string; user_id: string; amount_uatom: string; status: string
  }>(
    `SELECT id, sng_id, user_id, amount_uatom, status
     FROM join_requests
     WHERE join_code = $1 AND status = 'pending' AND expires_at > now()`,
    [joinCode],
  )

  if (!req) return false

  // Idempotency key for this deposit — same as normal deposits
  const ikey = depositIdempotencyKey(deposit.txhash, deposit.msgIndex, deposit.subIndex)

  // If amount doesn't match the buy-in exactly, store as unmatched. This
  // protects against over/underpayment. Admin can review and refund manually.
  const expectedAmount = BigInt(req.amount_uatom)
  if (deposit.amount !== expectedAmount) {
    log.warn(
      { txhash: deposit.txhash, expected: String(expectedAmount), got: String(deposit.amount), joinCode },
      'Join deposit amount mismatch — stored as unmatched',
    )
    // Still return true so caller doesn't double-store as unmatched
    await insertUnmatched(pool, deposit, height)
    await notify({
      reason: 'join deposit amount mismatch',
      txhash: deposit.txhash,
      info: `code=${joinCode} expected=${String(expectedAmount)} got=${String(deposit.amount)}`,
    })
    return true
  }

  // Credit the user's ledger (idempotent)
  await creditUser(deposit, req.user_id, pool, log)

  // Confirm the join request with sender address (idempotent via UPDATE WHERE status='pending')
  await pool.query(
    `UPDATE join_requests
     SET status = 'confirmed', sender_address = $2, txhash = $3, confirmed_at = now()
     WHERE join_code = $1 AND status = 'pending'`,
    [joinCode, deposit.fromAddress, deposit.txhash],
  )

  log.info(
    { txhash: deposit.txhash, user: req.user_id, sngId: req.sng_id, joinCode },
    'Join deposit confirmed',
  )
  return true
}

/** Credit a user's ledger for a deposit. Idempotent via idempotency key. */
async function creditUser(
  deposit: Deposit,
  userId: string,
  pool: Pool,
  log: Logger,
): Promise<void> {
  const houseId = await ledger.getHouseUserId()
  const ikey = depositIdempotencyKey(deposit.txhash, deposit.msgIndex, deposit.subIndex)

  await ledger.post([
    {
      user_id: userId,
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
    { txhash: deposit.txhash, user: userId, amount: String(deposit.amount) },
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
