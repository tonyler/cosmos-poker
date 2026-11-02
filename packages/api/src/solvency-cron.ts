import { reconcileSolvency, type BalanceAdapter, type Logger } from '@poker/chain'
import { notify, type NotifyContext } from '@poker/ledger'

// ponytail: structural pool type avoids a hard dep on @types/pg here
interface QueryablePool {
  query<T extends Record<string, unknown>>(sql: string): Promise<{ rows: T[] }>
}

export interface SolvencyResult {
  ok: boolean
  checkedAt: string
  /** Stringified bigints — safe for JSON serialization. */
  drift: string
  userLedgerSum: string
  chainBalance: string
  inFlightUatom: string
}

// ponytail: module-level singleton; only one solvency cron runs per process.
let lastResult: SolvencyResult | null = null

export function getLastSolvency(): SolvencyResult | null {
  return lastResult
}

/** A payout must only rely on a recent, successful independent reconciliation. */
export function hasFreshSolvency(maxAgeMs: number): boolean {
  if (!lastResult?.ok) return false
  return Date.now() - new Date(lastResult.checkedAt).getTime() <= maxAgeMs
}

/** Run one solvency check. Exported so tests can call it directly. */
export async function runSolvencyCheck(
  pool: QueryablePool,
  balance: BalanceAdapter,
  depositAddress: string,
  thresholdUatom: bigint,
  log: Logger,
  notifyFn: (ctx: NotifyContext) => Promise<void> = notify,
): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const report = await reconcileSolvency(pool as any, balance, depositAddress)
    // Positive drift = chain has more than users are owed (house over-funded, fine).
    // Only alert when drift is negative = house cannot cover user balances.
    const ok = report.drift >= 0n || -report.drift <= thresholdUatom

    lastResult = {
      ok,
      checkedAt: new Date().toISOString(),
      drift: String(report.drift),
      userLedgerSum: String(report.userLedgerSum),
      chainBalance: String(report.chainBalance),
      inFlightUatom: String(report.inFlightUatom),
    }

    log.info(
      {
        drift: lastResult.drift,
        userLedgerSum: lastResult.userLedgerSum,
        chainBalance: lastResult.chainBalance,
        inFlightUatom: lastResult.inFlightUatom,
        ok,
      },
      'solvency check',
    )

    if (!ok) {
      await notifyFn({
        reason: 'solvency_drift',
        driftUatom: lastResult.drift,
        ledgerTotalUatom: lastResult.userLedgerSum,
        chainBalanceUatom: lastResult.chainBalance,
      })
    }
  } catch (err) {
    log.error({ err }, 'solvency check failed')
  }
}

export function startSolvencyCron(
  pool: QueryablePool,
  balance: BalanceAdapter,
  depositAddress: string,
  intervalMs: number,
  thresholdUatom: bigint,
  log: Logger,
  runImmediately = true,
): NodeJS.Timeout {
  const run = () => void runSolvencyCheck(pool, balance, depositAddress, thresholdUatom, log)
  if (runImmediately) run()
  return setInterval(run, intervalMs)
}
