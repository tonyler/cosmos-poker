import { notify, type NotifyContext } from '@poker/ledger'
import { getLastSolvency } from './solvency-cron.js'

/**
 * The money services fail quietly: a stalled deposit watcher credits nobody,
 * a stopped withdrawal worker pays nobody, a failing solvency check just keeps
 * withdrawals closed. This check raises one alert when each goes wrong, and
 * again only after it has recovered and gone wrong once more.
 */

interface QueryablePool {
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
}

export interface ChainAlertLimits {
  /** The watcher polls about every block; no poll for this long is a stall. */
  watcherStaleMs: number
  /** A withdrawal request nobody has picked up for this long. */
  requestedWaitMs: number
  /** A broadcast withdrawal still unsettled this long after its last update (expiry is ~10 min). */
  broadcastWaitMs: number
  /** The solvency check has produced no result for this long. */
  solvencyStaleMs: number
}

export const defaultChainAlertLimits = (solvencyIntervalMs: number): ChainAlertLimits => ({
  watcherStaleMs: 3 * 60_000,
  requestedWaitMs: 10 * 60_000,
  broadcastWaitMs: 30 * 60_000,
  solvencyStaleMs: 3 * solvencyIntervalMs,
})

/** What is wrong right now, by alert reason. */
export type ChainProblems = Map<string, NotifyContext>

export async function findChainProblems(
  pool: QueryablePool,
  limits: ChainAlertLimits,
  now: Date = new Date(),
): Promise<ChainProblems> {
  const problems: ChainProblems = new Map()
  const ago = (ms: number) => new Date(now.getTime() - ms)

  const { rows: [cursor] } = await pool.query<{ polled_at: Date | null; last_height: string }>(
    'SELECT polled_at, last_height FROM chain_cursor WHERE id = 1',
  )
  if (!cursor?.polled_at || cursor.polled_at < ago(limits.watcherStaleMs)) {
    problems.set('deposit watcher stalled', {
      reason: 'deposit watcher stalled',
      info: cursor?.polled_at ? `last poll ${cursor.polled_at.toISOString()}` : 'never polled',
    })
  }

  const { rows: [waiting] } = await pool.query<{ requested: number; broadcast: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'requested' AND created_at < $1)::int AS requested,
       COUNT(*) FILTER (WHERE status = 'broadcast' AND updated_at < $2)::int AS broadcast
     FROM withdrawals`,
    [ago(limits.requestedWaitMs), ago(limits.broadcastWaitMs)],
  )
  if (waiting && (waiting.requested > 0 || waiting.broadcast > 0)) {
    problems.set('withdrawals not moving', {
      reason: 'withdrawals not moving',
      info: `${waiting.requested} waiting to be sent, ${waiting.broadcast} sent but unsettled`,
    })
  }

  const solvency = getLastSolvency()
  if (!solvency || new Date(solvency.checkedAt) < ago(limits.solvencyStaleMs)) {
    problems.set('solvency check not running', {
      reason: 'solvency check not running',
      info: solvency ? `last result ${solvency.checkedAt}` : 'no result yet',
    })
  }
  return problems
}

/** Alert each problem once when it starts. Returns the problems now open. */
export async function alertChainProblems(
  pool: QueryablePool,
  limits: ChainAlertLimits,
  open: Set<string>,
  notifyFn: (ctx: NotifyContext) => Promise<void> = notify,
  now: Date = new Date(),
): Promise<Set<string>> {
  const problems = await findChainProblems(pool, limits, now)
  for (const [reason, ctx] of problems) {
    if (!open.has(reason)) await notifyFn(ctx)
  }
  return new Set(problems.keys())
}

export function startChainAlerts(
  pool: QueryablePool,
  limits: ChainAlertLimits,
  intervalMs: number,
  log: { error(obj: object, msg?: string): void },
): NodeJS.Timeout {
  let open = new Set<string>()
  return setInterval(() => {
    alertChainProblems(pool, limits, open)
      .then((next) => { open = next })
      .catch((err) => log.error({ err }, 'chain health check failed'))
  }, intervalMs)
}
