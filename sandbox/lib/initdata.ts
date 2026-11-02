/**
 * Sign Telegram Mini App initData exactly like Telegram does, so the real
 * /api/session endpoint (packages/auth verifyInitData) accepts it.
 */
import crypto from 'node:crypto'
import type { FakeUser } from './users.js'

export function signInitData(
  user: FakeUser,
  botToken: string,
  opts: { startParam?: string; authDate?: number } = {},
): string {
  const params = new URLSearchParams()
  params.set('query_id', 'AAS' + crypto.randomBytes(8).toString('hex'))
  params.set('user', JSON.stringify(user))
  params.set('auth_date', String(opts.authDate ?? Math.floor(Date.now() / 1000)))
  if (opts.startParam) params.set('start_param', opts.startParam)
  // Telegram also sends an Ed25519 "signature" (for third-party validation). The
  // @telegram-apps SDK refuses initData without it; the server only checks `hash`.
  params.set('signature', crypto.randomBytes(64).toString('base64url'))

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest()
  params.set('hash', crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex'))
  return params.toString()
}

/**
 * Hash fragment the Telegram client puts on the Mini App URL. The
 * @telegram-apps SDK reads launch params (and the raw initData) from here.
 */
export function launchHash(initData: string, startParam?: string): string {
  const lp = new URLSearchParams()
  lp.set('tgWebAppData', initData)
  lp.set('tgWebAppVersion', '8.0')
  lp.set('tgWebAppPlatform', 'tdesktop')
  lp.set('tgWebAppThemeParams', JSON.stringify({
    bg_color: '#17212b', text_color: '#f5f5f5', hint_color: '#708499',
    link_color: '#6ab3f3', button_color: '#5288c1', button_text_color: '#ffffff',
    secondary_bg_color: '#232e3c',
  }))
  if (startParam) lp.set('tgWebAppStartParam', startParam)
  return '#' + lp.toString()
}
