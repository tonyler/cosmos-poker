import type { Pool } from 'pg'
import type { BalanceAdapter } from './types.js'

export interface SolvencyReport {
  /** SUM of all non-house ledger entries (what users are owed). */
  userLedgerSum: bigint
  /** Actual on-chain balance of the deposit address. */
  chainBalance: bigint
  /** net_uatom of withdrawals currently in-flight (debited from ledger, not yet on chain). */
  inFlightUatom: bigint
  /**
   * chainBalance - (userLedgerSum + inFlightUatom).
   * Zero = perfectly balanced. Non-zero = investigate.
   */
  drift: bigint
}

/**
 * Compare ledger state against the on-chain deposit address balance.
 *
 * Intended to run on a cron and alert when drift != 0.
 *
 * In-flight withdrawals (signing/broadcast) are already debited from the ledger
 * but haven't left the deposit address yet — they're added back to get the
 * expected chain balance.
 */
export async function reconcileSolvency(
  pool: Pool,
  balance: BalanceAdapter,
  depositAddress: string,
): Promise<SolvencyReport> {
  const [{ rows: ledgerRows }, { rows: inflightRows }, chainBalance] = await Promise.all([
    // What the wallet must hold: players' balances, plus buy-ins held in games
    // still running (charged, but not paid out yet).
    pool.query<{ total: bigint }>(
      `SELECT (
         COALESCE((SELECT SUM(le.amount_uatom) FROM ledger_entries le JOIN users u ON u.id = le.user_id
                   WHERE u.telegram_id IS DISTINCT FROM 0), 0)
         + COALESCE((SELECT SUM(prize_pool_uatom) FROM sngs
                     WHERE parent_id IS NULL AND wallet_creator IS NULL AND escrow_contract IS NULL AND status IN ('starting', 'running', 'needs_review')), 0)
         + COALESCE((SELECT SUM(prize_pool_uatom) FROM chess_matches WHERE NOT wallet_escrow AND escrow_contract IS NULL AND status = 'running'), 0)
       )::bigint AS total`,
    ),
    pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(net_uatom), 0)::bigint AS total
       FROM withdrawals
       WHERE status IN ('signing','broadcast','needs_review')`,
    ),
    balance.getBalance(depositAddress),
  ])

  const userLedgerSum = BigInt(ledgerRows[0].total)
  const inFlightUatom = BigInt(inflightRows[0].total)
  const drift = chainBalance - userLedgerSum - inFlightUatom

  return { userLedgerSum, chainBalance, inFlightUatom, drift }
}
