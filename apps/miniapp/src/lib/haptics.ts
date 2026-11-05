// Telegram haptics. A no-op outside Telegram (browser, sandbox, tests).
// The SDK is loaded lazily, as in App, to keep it out of the first bundle.

type Impact = 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'
type Notice = 'success' | 'warning' | 'error'

let post: Promise<((event: string, params: Record<string, string>) => void) | null> | null = null

function send(params: Record<string, string>) {
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') return
  post ??= import('@telegram-apps/sdk-react')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .then((sdk) => sdk.postEvent as any)
    .catch(() => null)
  void post.then((fn) => {
    try { fn?.('web_app_trigger_haptic_feedback', params) } catch { /* not inside Telegram */ }
  })
}

export const haptic = {
  impact: (style: Impact = 'light') => send({ type: 'impact', impact_style: style }),
  notify: (type: Notice) => send({ type: 'notification', notification_type: type }),
}
