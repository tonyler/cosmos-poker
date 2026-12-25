import {
  balanced,
  BroadcastRejectedError,
  ensureEscrowGrant,
  isStrictPlayerSendAllowance,
  walletTotals,
  recoverPayment,
  sendNextPayment,
  validAccount,
  type FeegrantAdapter,
  type SigningAdapter,
  type WalletPolicy,
  type TxData,
} from '@poker/chain'
import type { Pool } from 'pg'
import { expireWalletGames, ingestWalletTx } from './wallet.js'

export interface WalletRpc {
  getBalanceAt(address: string, height: number): Promise<bigint>
  sponsorReady(height: number): Promise<boolean>
  sponsorBudget?(height: number): Promise<{ ready: boolean; availableFee: bigint }>
  getHeight(): Promise<number>
  getIncomingTxs(after: number, through: number, recipient: string): Promise<TxData[]>
}

async function openObligationCount(pool: Pool): Promise<bigint> {
  const {
    rows: [counts],
  } = await pool.query(
    `SELECT
       (SELECT count(*)::bigint FROM wallet_payments p
         WHERE NOT EXISTS (SELECT 1 FROM wallet_attempts a WHERE a.payment_id=p.id AND a.status='confirmed'))
       + (SELECT count(*)::bigint FROM wallet_tickets WHERE status IN ('held','pending')) AS obligations`,
  )
  return BigInt(counts.obligations)
}

async function evaluateFeeReserve(pool: Pool, p: WalletPolicy, rpc: WalletRpc, height: number) {
  if (!rpc.sponsorBudget) {
    if (!(await rpc.sponsorReady(height))) throw new Error('Wallet fee grant unavailable')
    return { canAcceptNew: true }
  }
  const budget = await rpc.sponsorBudget(height)
  const gasFee = BigInt(p.gasFee)
  if (!budget.ready || budget.availableFee < gasFee) throw new Error('Wallet fee grant unavailable')
  const obligations = await openObligationCount(pool)
  const minReserveFee = (obligations + BigInt(p.feeMinReserveTxs)) * gasFee
  const warnFee = (obligations + BigInt(p.feeWarnTxs)) * gasFee
  await pool.query(
    `UPDATE wallet_cursor
     SET fee_available_uatom=$1, fee_min_reserve_uatom=$2, fee_warn_uatom=$3, fee_updated_at=now()`,
    [String(budget.availableFee), String(minReserveFee), String(warnFee)],
  )
  const detail = JSON.stringify({
    availableFee: String(budget.availableFee),
    minReserveFee: String(minReserveFee),
    warnFee: String(warnFee),
    openObligations: String(obligations),
    remainingTxs: String(budget.availableFee / gasFee),
  })
  if (budget.availableFee < warnFee) {
    await pool.query(
      `INSERT INTO alerts(reason,detail)
       SELECT 'wallet_fee_low',$1 WHERE NOT EXISTS (
         SELECT 1 FROM alerts WHERE reason='wallet_fee_low' AND resolved_at IS NULL)`,
      [detail],
    )
  } else {
    await pool.query(`UPDATE alerts SET resolved_at=now() WHERE reason='wallet_fee_low' AND resolved_at IS NULL`)
  }
  if (budget.availableFee < minReserveFee) {
    await pool.query(
      `INSERT INTO alerts(reason,detail)
       SELECT 'wallet_fee_reserve_low',$1 WHERE NOT EXISTS (
         SELECT 1 FROM alerts WHERE reason='wallet_fee_reserve_low' AND resolved_at IS NULL)`,
      [detail],
    )
    return { canAcceptNew: false }
  }
  await pool.query(`UPDATE alerts SET resolved_at=now() WHERE reason='wallet_fee_reserve_low' AND resolved_at IS NULL`)
  return { canAcceptNew: true }
}

export interface ProcessFeegrantsResult {
  granted: number
  reused: number
  failed: number
  pausedForReserve: boolean
}

/**
 * Isolated sponsor worker pass: processes pending player buy-in feegrants queued
 * by the keyless API in `wallet_feegrants`.
 *
 * Security invariants:
 * - Only runs with WALLET_SPONSOR_MNEMONIC (never in API or client).
 * - Never grants to policy.address (escrow) or policy.sponsor (self) via player queue.
 * - Strictly caps each player grant to WALLET_GAS_FEE for /cosmos.bank.v1beta1.MsgSend only.
 * - Enforces per-user, per-grantee and global anti-drain rate limits independently of the API.
 * - Fail-closed when sponsor balance is below min reserve.
 */
export function sanitizeFeegrantError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error'
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/:\/\/[^/\s@]+@/g, '://***@')
    .replace(/\b(?:[a-z]{3,12}\s+){11,}[a-z]{3,12}\b/g, '[redacted]')
    .trim()
  const truncated = cleaned.length > 140 ? cleaned.slice(0, 140) + '...' : cleaned
  return truncated ? `Feegrant broadcast failed: ${truncated}` : 'Feegrant broadcast failed'
}

export async function processFeegrants(
  pool: Pool,
  policy: WalletPolicy,
  adapter: FeegrantAdapter,
  opts: { canAcceptNew?: boolean; nowSec?: bigint; maxPerTick?: number } = {},
): Promise<ProcessFeegrantsResult> {
  if (adapter.granterAddress !== policy.sponsor) {
    throw new Error('Sponsor signer mismatch')
  }
  const nowSec = opts.nowSec ?? BigInt(Math.floor(Date.now() / 1000))
  const maxPerTick = opts.maxPerTick ?? 1
  const gasFee = BigInt(policy.gasFee)

  await pool.query(
    `UPDATE wallet_feegrants g SET status='expired', updated_at=now()
     FROM wallet_tickets t
     WHERE g.ticket=t.memo AND g.status='pending' AND (g.expires_at<=now() OR t.status<>'pending')`,
  )

  const { rows: pending } = await pool.query<{
    ticket: string
    user_id: string
    grantee: string
    amount: string
    expires_at: Date
  }>(
    `SELECT g.ticket, g.user_id, g.grantee, g.amount::text, g.expires_at
     FROM wallet_feegrants g
     JOIN wallet_tickets t ON t.memo = g.ticket
     WHERE g.status = 'pending' AND t.status = 'pending' AND g.expires_at > now()
     ORDER BY g.created_at ASC
     LIMIT $1`,
    [maxPerTick],
  )
  if (pending.length === 0) {
    return { granted: 0, reused: 0, failed: 0, pausedForReserve: false }
  }

  const obligations = await openObligationCount(pool)
  const minReserveFee = (obligations + BigInt(policy.feeMinReserveTxs)) * gasFee
  let balance = await adapter.getBalance()
  if (opts.canAcceptNew === false || balance < minReserveFee) {
    const failedRes = await pool.query(
      `UPDATE wallet_feegrants SET status='failed', error='Sponsor fee reserve low', updated_at=now()
       WHERE status='pending'`,
    )
    return { granted: 0, reused: 0, failed: failedRes.rowCount ?? 0, pausedForReserve: true }
  }

  let granted = 0
  let reused = 0
  let failed = 0

  for (const row of pending) {
    const failRow = async (reason: string) => {
      await pool.query(
        `UPDATE wallet_feegrants SET status='failed', error=$2, updated_at=now()
         WHERE ticket=$1 AND status='pending'`,
        [row.ticket, reason],
      )
      failed++
    }

    if (
      !validAccount(row.grantee, policy.prefix) ||
      row.grantee === policy.address ||
      row.grantee === policy.sponsor
    ) {
      await failRow('Invalid feegrant target')
      continue
    }
    if (BigInt(row.amount) !== gasFee) {
      await failRow('Feegrant amount exceeds policy cap')
      continue
    }

    const {
      rows: [rate],
    } = await pool.query<{
      user_hour: string
      user_day: string
      grantee_hour: string
      grantee_day: string
      global_hour: string
    }>(
      `SELECT
         count(*) FILTER (WHERE user_id=$1 AND status='active' AND created_at>now()-interval '1 hour') AS user_hour,
         count(*) FILTER (WHERE user_id=$1 AND status='active' AND created_at>now()-interval '24 hours') AS user_day,
         count(*) FILTER (WHERE grantee=$2 AND status='active' AND created_at>now()-interval '1 hour') AS grantee_hour,
         count(*) FILTER (WHERE grantee=$2 AND status='active' AND created_at>now()-interval '24 hours') AS grantee_day,
         count(*) FILTER (WHERE status='active' AND created_at>now()-interval '1 hour') AS global_hour
       FROM wallet_feegrants`,
      [row.user_id, row.grantee],
    )
    if (
      Number(rate.user_hour) >= policy.grantMaxPerHour ||
      Number(rate.grantee_hour) >= policy.grantMaxPerHour ||
      Number(rate.user_day) >= policy.grantMaxPerDay ||
      Number(rate.grantee_day) >= policy.grantMaxPerDay ||
      Number(rate.global_hour) >= policy.grantGlobalPerHour
    ) {
      await failRow('Feegrant rate limit exceeded')
      continue
    }

    try {
      const expiresAtSec = BigInt(Math.floor(new Date(row.expires_at).getTime() / 1000))
      if (expiresAtSec <= nowSec) {
        await pool.query(
          `UPDATE wallet_feegrants SET status='expired', updated_at=now() WHERE ticket=$1 AND status='pending'`,
          [row.ticket],
        )
        continue
      }
      const existing = await adapter.getAllowance(row.grantee)
      const minReuseUntilSec = expiresAtSec < nowSec + 120n ? expiresAtSec : nowSec + 120n
      if (isStrictPlayerSendAllowance(existing, policy, nowSec, minReuseUntilSec)) {
        await pool.query(
          `UPDATE wallet_feegrants SET status='active', error=NULL, updated_at=now()
           WHERE ticket=$1 AND status='pending'`,
          [row.ticket],
        )
        reused++
        continue
      }
      // Need enough sponsor funds to cover both the grant tx fee and the granted allowance above reserve.
      if (balance < minReserveFee + gasFee * 2n) {
        await failRow('Sponsor fee reserve low')
        continue
      }
      const { txHash } = await adapter.grantSendAllowance({
        grantee: row.grantee,
        spendLimitUatom: gasFee,
        expiresAtSec,
        replaceExisting: existing !== null,
      })
      balance -= gasFee * 2n
      await pool.query(
        `UPDATE wallet_feegrants SET status='active', tx_hash=$2, error=NULL, updated_at=now()
         WHERE ticket=$1 AND status='pending'`,
        [row.ticket, txHash],
      )
      granted++
    } catch (err) {
      const safeReason = sanitizeFeegrantError(err)
      const isTransient =
        isTransientRpcError(err) ||
        (err instanceof Error && /(?:code 32\b|account sequence mismatch|stale sponsor sequence)/i.test(err.message))
      if (isTransient) {
        console.warn(`[wallet-worker] transient feegrant error for ${row.ticket}: ${safeReason}`)
        await pool.query(
          `UPDATE wallet_feegrants SET error=$2, updated_at=now()
           WHERE ticket=$1 AND status='pending'`,
          [row.ticket, safeReason],
        )
        break
      }
      console.error(`[wallet-worker] feegrant failed for ${row.ticket}: ${safeReason}`)
      await failRow(safeReason)
    }
  }

  return { granted, reused, failed, pausedForReserve: false }
}

const TRANSIENT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNABORTED',
  'ESOCKETTIMEDOUT',
  'ABORT_ERR',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
])

const TRANSIENT_MESSAGE_RE =
  /(?:\b(?:fetch failed|failed to fetch|network ?error|socket hang up|econnreset|etimedout|econnrefused|enotfound|eai_again|epipe|timed out|timeout|temporarily unavailable|too many requests|service unavailable|bad gateway|gateway timeout|rate limit(?:ed)?)\b|\b(?:bad status on response|rpc http|http status|status code)\s*:?\s*(?:408|429|500|502|503|504)\b)/i

/**
 * Strict allowlist for transient RPC/network transport errors.
 * Fail-closed by default: hard invariants (balance drift, fee grant unavailable,
 * sequence review, scope/height mismatch, signer mismatch, BroadcastRejectedError,
 * Postgres errors, or unknown errors) always return false.
 */
export function isTransientRpcError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 3) return false
  if (error instanceof BroadcastRejectedError) return false
  const e = error as {
    name?: unknown
    code?: unknown
    message?: unknown
    severity?: unknown
    cause?: unknown
    errors?: unknown
  }
  // Never treat Postgres database errors as transient RPC errors.
  if (typeof e.severity === 'string' && typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) {
    return false
  }
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return true
  if (typeof e.code === 'string' && TRANSIENT_ERROR_CODES.has(e.code)) return true
  if (typeof e.message === 'string' && TRANSIENT_MESSAGE_RE.test(e.message)) return true
  if (e.cause && isTransientRpcError(e.cause, depth + 1)) return true
  if (Array.isArray(e.errors) && e.errors.length > 0 && e.errors.every((inner) => isTransientRpcError(inner, depth + 1))) {
    return true
  }
  return false
}

export async function walletTick(
  pool: Pool,
  policy: WalletPolicy,
  rpc: WalletRpc,
  signer: SigningAdapter,
  feegrant?: FeegrantAdapter,
) {
  const p = policy
  if (signer.fromAddress !== p.address) throw new Error('Escrow signer mismatch')
  if (feegrant && feegrant.granterAddress !== p.sponsor) throw new Error('Sponsor signer mismatch')
  const lock = await pool.connect()
  let acquired = false
  try {
    acquired = (await lock.query('SELECT pg_try_advisory_lock(170119, 202612) AS ok')).rows[0].ok
    if (!acquired) return
    const head = await rpc.getHeight()
    const final = head - p.confirmations + 1
    if (!Number.isSafeInteger(head) || final < p.startHeight) throw new Error('Invalid wallet scan height')
    const scope = [p.chainId, p.denom, p.address, p.sponsor, p.confirmations, p.startHeight, p.gas, p.gasFee]
    await pool.query(
      `INSERT INTO wallet_cursor(chain_id,denom,address,sponsor,confirmations,start_height,gas,gas_fee,height)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
      [...scope, p.startHeight - 1],
    )
    const {
      rows: [cursor],
    } = await pool.query(
      'SELECT height FROM wallet_cursor WHERE chain_id=$1 AND denom=$2 AND address=$3 AND sponsor=$4 AND confirmations=$5 AND start_height=$6 AND gas=$7 AND gas_fee=$8',
      scope,
    )
    if (!cursor) throw new Error('Wallet scope or chain height mismatch')
    const cursorHeight = Number(cursor.height)
    if (cursorHeight > final) {
      if (cursorHeight - final <= 10) {
        throw new Error(`RPC temporarily unavailable: lagging head height ${final} behind cursor ${cursorHeight}`)
      }
      throw new Error('Wallet scope or chain height mismatch')
    }
    // Search a bounded overlap to catch delayed indexing, dedup by receipt hash.
    const through = Math.min(final, Number(cursor.height) + 1000)
    const after = Math.max(p.startHeight - 1, Number(cursor.height) - 20)
    const txs = await rpc.getIncomingTxs(after, through, p.address)
    for (const tx of txs) {
      if (tx.height <= after || tx.height > through) throw new Error('RPC returned an out-of-range tx')
      await ingestWalletTx(pool, p, tx, head)
    }
    await pool.query('UPDATE wallet_cursor SET height=GREATEST(height,$1)', [through])
    await expireWalletGames(pool)
    if (through !== final) {
      await pool.query('UPDATE wallet_cursor SET healthy_at=NULL')
      return
    }
    if (feegrant) {
      await ensureEscrowGrant(p, feegrant)
    }
    let lastCanAcceptNew = true
    let reconciled = false
    const reconcile = async () => {
      const totals = await walletTotals(pool)
      const balance = await rpc.getBalanceAt(p.address, final)
      if (!balanced(totals, balance)) throw new Error('Wallet journal and chain differ. Signing paused.')
      const { canAcceptNew } = await evaluateFeeReserve(pool, p, rpc, final)
      lastCanAcceptNew = canAcceptNew
      reconciled = true
      await pool.query(
        canAcceptNew
          ? 'UPDATE wallet_cursor SET healthy_at=now()'
          : 'UPDATE wallet_cursor SET healthy_at=NULL',
      )
      await pool.query(
        `UPDATE alerts SET resolved_at=now() WHERE reason='wallet_worker_paused' AND resolved_at IS NULL`,
      )
    }
    if (!(await recoverPayment(pool, signer, p, head, reconcile))) {
      if (feegrant && reconciled && lastCanAcceptNew) {
        await processFeegrants(pool, p, feegrant, { canAcceptNew: lastCanAcceptNew })
      }
      return
    }
    await reconcile()
    await sendNextPayment(pool, signer, p, final)
    if (feegrant) {
      await processFeegrants(pool, p, feegrant, { canAcceptNew: lastCanAcceptNew })
    }
  } catch (error) {
    if (acquired && !isTransientRpcError(error)) {
      await pool.query('UPDATE wallet_cursor SET healthy_at=NULL')
      await pool.query(`INSERT INTO alerts(reason,detail)
        SELECT 'wallet_worker_paused','{}' WHERE NOT EXISTS (
          SELECT 1 FROM alerts WHERE reason='wallet_worker_paused' AND resolved_at IS NULL)`)
    }
    throw error
  } finally {
    // Drop the session if unlocking fails. Never return a locked connection.
    if (acquired) {
      try {
        await lock.query('SELECT pg_advisory_unlock(170119, 202612)')
      } catch (err) {
        lock.release(true)
        throw err
      }
    }
    lock.release()
  }
}
