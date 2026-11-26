/** Something a person has to look at: a game that couldn't settle, a
 * withdrawal in an unknown state, the books drifting from the chain.
 *
 * Every alert is stored (the admin page and `pnpm admin alerts` list the open
 * ones), logged as an error, and posted to ALERT_WEBHOOK_URL when it is set
 * (any URL that takes JSON: Slack and Discord read `text` / `content`). No
 * setup per process. An alert never throws into its caller. */

import type pg from 'pg'

export interface NotifyContext {
  reason: string
  sngId?: string
  withdrawalId?: string
  tableId?: string
  /** A short human-readable detail. */
  info?: string
  /** A deposit that could not be credited. */
  txhash?: string
  amountUatom?: string
  /** Solvency drift alert fields (all stringified bigints). */
  driftUatom?: string
  ledgerTotalUatom?: string
  chainBalanceUatom?: string
}

let db: (() => pg.Pool | undefined) = () => undefined

/** Called by the ledger's init(): where alerts are stored. */
export function setAlertStore(getPool: () => pg.Pool | undefined): void {
  db = getPool
}

export async function notify(ctx: NotifyContext): Promise<void> {
  const { reason, ...detail } = ctx
  console.error('[alert]', JSON.stringify(ctx))
  try {
    await db()?.query(`INSERT INTO alerts (reason, detail) VALUES ($1, $2)`, [reason, JSON.stringify(detail)])
  } catch { /* the log line above still has it */ }
  const url = process.env.ALERT_WEBHOOK_URL
  if (!url) return
  try {
    const text = `⚠️ ${reason} ${JSON.stringify(detail)}`
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text, reason, ...detail }),
      signal: AbortSignal.timeout(5_000),
    })
  } catch { /* stored and logged */ }
}
