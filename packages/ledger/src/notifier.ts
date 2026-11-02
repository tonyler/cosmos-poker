// ponytail: global singleton sink; no-op default means tests need zero setup.
// Upgrade path: swap the sink, not this module.

export interface NotifyContext {
  reason: string
  sngId?: string
  withdrawalId?: string
  tableId?: string
  /** Solvency drift alert fields (all stringified bigints). */
  driftUatom?: string
  ledgerTotalUatom?: string
  chainBalanceUatom?: string
}

export type NotifierSink = (ctx: NotifyContext) => void | Promise<void>

let _sink: NotifierSink = () => {}

export function initNotifier(sink: NotifierSink): void {
  _sink = sink
}

export async function notify(ctx: NotifyContext): Promise<void> {
  try {
    await _sink(ctx)
  } catch { /* notifier must never crash the caller */ }
}

export function consoleNotifierSink(): NotifierSink {
  return (ctx) => console.error('[needs_review]', JSON.stringify(ctx))
}

// ponytail: uses Bot API sendMessage directly — no intermediate webhook service needed
export function telegramNotifierSink(botToken: string, chatId: string): NotifierSink {
  return async (ctx) => {
    const text = `⚠️ needs_review: ${JSON.stringify(ctx)}`
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    })
  }
}
