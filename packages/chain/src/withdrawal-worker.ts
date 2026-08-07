import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { txHashFromBytes } from './signing.js'
import { transition } from './withdrawals.js'
import type { Lock, Logger, WithdrawalRow } from './types.js'
import type { SigningAdapter } from './signing.js'

export interface WithdrawalWorkerConfig {
  pollIntervalMs: number
  pollTries: number
}

export interface WithdrawalWorkerDeps {
  signing: SigningAdapter
  pool: Pool
  lock: Lock
  config: WithdrawalWorkerConfig
  log: Logger
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Main worker loop. Returns when:
 *   - a needs_review situation arises (human intervention required), OR
 *   - the optional AbortSignal is aborted (for graceful shutdown / tests).
 *
 * SINGLE INSTANCE ONLY — enforced by the Redis lock.
 */
export async function runWithdrawalWorker(deps: WithdrawalWorkerDeps, signal?: AbortSignal): Promise<void> {
  // Handle rows left in unstable states by a previous run.
  const hadUncertainty = await recoverStuckRows(deps)
  if (hadUncertainty) {
    deps.log.error(
      {},
      'Withdrawal worker stopping — signing rows found on startup require manual review before restarting.',
    )
    process.exitCode = 1
    return
  }

  while (!signal?.aborted) {
    const acquired = await deps.lock.acquire()
    if (!acquired) {
      deps.log.warn({}, 'Withdrawal worker: could not acquire lock, another instance running')
      await sleep(deps.config.pollIntervalMs)
      continue
    }

    let ok = true
    try {
      ok = await processOne(deps)
    } finally {
      await deps.lock.release()
    }

    if (!ok) {
      deps.log.error(
        {},
        'Withdrawal worker stopping — a row is in needs_review. Inspect and resolve manually before restarting.',
      )
      process.exitCode = 1
      return
    }

    await sleep(deps.config.pollIntervalMs)
  }
}

// ─── Recovery ────────────────────────────────────────────────────────────────

/**
 * Called once on startup. Handles rows left in unstable states by a crash.
 *
 * 'signing' (with or without txhash): we cannot know whether a tx was broadcast.
 *   → needs_review. NEVER auto-retry.
 *
 * 'broadcast' (txhash present by invariant): the tx was broadcast and we just
 *   missed the confirmation. Resume polling.
 *
 * Returns true if any signing rows were found (caller should stop the worker).
 */
async function recoverStuckRows(deps: WithdrawalWorkerDeps): Promise<boolean> {
  const { pool, log } = deps

  // All signing rows → needs_review (conservative: we don't know if broadcast happened)
  const { rows: signing } = await pool.query<WithdrawalRow>(
    `UPDATE withdrawals
     SET status = 'needs_review',
         failure_reason = 'orphaned signing row on worker restart',
         updated_at = now()
     WHERE status = 'signing'
     RETURNING *`,
  )
  for (const row of signing) {
    log.error(
      { withdrawalId: row.id, txhash: row.txhash },
      'Withdrawal worker: signing row moved to needs_review on startup — manual review required',
    )
  }

  // Broadcast rows: txhash was saved and broadcastSync succeeded — just resume polling
  const { rows: broadcast } = await pool.query<WithdrawalRow>(
    `SELECT * FROM withdrawals WHERE status = 'broadcast'`,
  )
  for (const row of broadcast) {
    log.info({ withdrawalId: row.id, txhash: row.txhash }, 'Resuming polling for broadcast withdrawal')
    // Best-effort poll; if not found, leave as broadcast for next startup.
    await pollForConfirmation(row, deps).catch((e) =>
      log.error({ err: e, withdrawalId: row.id }, 'Recovery poll failed'),
    )
  }

  return signing.length > 0
}

// ─── Main processing ─────────────────────────────────────────────────────────

/**
 * Claim and process one 'requested' withdrawal.
 * Returns false if the worker should stop (needs_review).
 */
async function processOne(deps: WithdrawalWorkerDeps): Promise<boolean> {
  const row = await claimOne(deps.pool)
  if (!row) return true // nothing to do

  return processWithdrawal(row, deps)
}

/** SELECT FOR UPDATE SKIP LOCKED + guarded transition to 'signing'. */
async function claimOne(pool: Pool): Promise<WithdrawalRow | null> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<WithdrawalRow>(
      `SELECT * FROM withdrawals
       WHERE status = 'requested'
       ORDER BY created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    )
    if (rows.length === 0) {
      await client.query('COMMIT')
      return null
    }
    const row = rows[0]
    const { rowCount } = await client.query(
      `UPDATE withdrawals SET status = 'signing', updated_at = now()
       WHERE id = $1 AND status = 'requested'`,
      [row.id],
    )
    if (rowCount !== 1) {
      // Race condition (shouldn't happen with FOR UPDATE, but be safe)
      await client.query('ROLLBACK')
      return null
    }
    await client.query('COMMIT')
    return { ...row, status: 'signing' }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/**
 * Sign, broadcast, and poll a single withdrawal.
 * Returns false if the worker must stop.
 */
async function processWithdrawal(row: WithdrawalRow, deps: WithdrawalWorkerDeps): Promise<boolean> {
  const { pool, signing, log } = deps

  log.info({ withdrawalId: row.id, amount: String(row.net_uatom), to: row.to_address }, 'Processing withdrawal')

  // Step 1: get fresh account info (never cache across withdrawals)
  let signerData: Awaited<ReturnType<typeof signing.getAccountInfo>>
  try {
    signerData = await signing.getAccountInfo()
  } catch (e: any) {
    await markNeedsReview(pool, row.id, `getAccountInfo failed: ${e.message}`, log)
    return false
  }

  // Step 2: sign
  let txBytes: Uint8Array
  try {
    txBytes = await signing.buildTxBytes(row.to_address, row.net_uatom, row.fee_uatom, signerData)
  } catch (e: any) {
    await markNeedsReview(pool, row.id, `sign failed: ${e.message}`, log)
    return false
  }

  // Step 3: compute hash and persist it BEFORE broadcast.
  // If we crash after this point, we have the hash to check the chain manually.
  const hash = txHashFromBytes(txBytes)
  await pool.query(
    `UPDATE withdrawals SET txhash = $2, sequence = $3, updated_at = now()
     WHERE id = $1 AND status = 'signing'`,
    [row.id, hash, String(signerData.sequence)],
  )

  // Step 4: broadcast (ANY throw → needs_review, stop worker)
  try {
    await signing.broadcastSync(txBytes)
  } catch (e: any) {
    // Ambiguous outcome — tx may or may not have landed. Human must verify by hash.
    await markNeedsReview(pool, row.id, `broadcast error: ${e.message}`, log)
    return false
  }

  // Step 5: committed to broadcast — must never re-sign this row
  await transition(pool, row.id, 'signing', 'broadcast')
  log.info({ withdrawalId: row.id, txhash: hash }, 'Withdrawal broadcast')

  // Step 6: poll for on-chain confirmation
  const updatedRow = { ...row, txhash: hash, status: 'broadcast' as const }
  await pollForConfirmation(updatedRow, deps)

  return true
}

async function pollForConfirmation(row: WithdrawalRow, deps: WithdrawalWorkerDeps): Promise<void> {
  const { pool, signing, lock, config, log } = deps
  const hash = row.txhash!

  for (let i = 0; i < config.pollTries; i++) {
    await sleep(config.pollIntervalMs)
    await lock.renew()

    const tx = await signing.getTx(hash).catch(() => null)
    if (!tx) continue

    if (tx.code === 0) {
      await transition(pool, row.id, 'broadcast', 'confirmed')
      log.info({ withdrawalId: row.id, txhash: hash }, 'Withdrawal confirmed')
    } else {
      await transition(pool, row.id, 'broadcast', 'failed', { failure_reason: `chain code ${tx.code}` })
      log.warn({ withdrawalId: row.id, txhash: hash, code: tx.code }, 'Withdrawal failed on chain — refunding')
      await postRefund(row, deps)
    }
    return
  }

  // Timed out polling — leave as 'broadcast'; next restart will resume polling
  log.warn({ withdrawalId: row.id, txhash: hash }, 'Polling timed out; will resume on next restart')
}

async function postRefund(row: WithdrawalRow, deps: WithdrawalWorkerDeps): Promise<void> {
  const houseId = await ledger.getHouseUserId()
  // Refund the full gross amount. Fee is waived since the tx failed on chain (gas burned).
  await ledger.post([
    {
      user_id: row.user_id,
      amount_uatom: row.amount_uatom,
      reason: 'adjustment',
      ref_type: 'withdrawal_id',
      ref_id: row.id,
      idempotency_key: `withdrawal_refund:${row.id}`,
    },
    {
      user_id: houseId,
      amount_uatom: -row.amount_uatom,
      reason: 'adjustment',
      ref_type: 'withdrawal_id',
      ref_id: row.id,
      idempotency_key: `withdrawal_refund:${row.id}:house`,
    },
  ])
  deps.log.info({ withdrawalId: row.id, amount: String(row.amount_uatom) }, 'Refund posted')
}

async function markNeedsReview(
  pool: Pool,
  id: string,
  reason: string,
  log: Logger,
): Promise<void> {
  await pool.query(
    `UPDATE withdrawals
     SET status = 'needs_review', failure_reason = $2, updated_at = now()
     WHERE id = $1 AND status = 'signing'`,
    [id, reason],
  )
  log.error({ withdrawalId: id, reason }, 'Withdrawal moved to needs_review — STOP and inspect manually')
}
