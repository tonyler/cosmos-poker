import crypto from 'node:crypto'

export interface TelegramUser {
  id: number
  firstName?: string
  lastName?: string
  username?: string
  languageCode?: string
  isPremium?: boolean
  photoUrl?: string
}

export type VerifyResult =
  | { ok: true; user: TelegramUser; authDate: Date }
  | { ok: false; reason: 'bad_hash' | 'expired' | 'malformed' | 'no_user' }

/**
 * Verify a Telegram Mini App initData string.
 *
 * Algorithm (per Telegram spec):
 *   secret_key  = HMAC_SHA256("WebAppData", botToken)
 *   expected    = HMAC_SHA256(secret_key, sorted_pairs_joined_with_\n)
 *   compare expected to `hash` with timingSafeEqual
 *
 * Never throws — all bad-input cases return { ok: false }.
 * Never log `initData` or `botToken` (see README).
 */
export function verifyInitData(
  initData: string,
  botToken: string,
  opts: { maxAgeSeconds?: number } = {},
): VerifyResult {
  const maxAge = opts.maxAgeSeconds ?? 3600

  // 1. Parse query string
  let params: URLSearchParams
  try {
    params = new URLSearchParams(initData)
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  // 2. Extract hash
  const hash = params.get('hash')
  if (!hash) return { ok: false, reason: 'malformed' }

  // Basic format guard before allocating buffers
  if (!/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, reason: 'bad_hash' }

  // 3. Build data_check_string: all pairs except `hash`, sorted by key
  const pairs: [string, string][] = []
  for (const [k, v] of params.entries()) {
    if (k !== 'hash') pairs.push([k, v])
  }
  pairs.sort(([a], [b]) => a.localeCompare(b))
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n')

  // 4-5. Compute expected HMAC
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest()
  const expectedHex = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex')

  // 6. Constant-time comparison
  const provided = Buffer.from(hash, 'hex')
  const expected = Buffer.from(expectedHex, 'hex')
  if (!crypto.timingSafeEqual(provided, expected)) {
    return { ok: false, reason: 'bad_hash' }
  }

  // Hash verified — the rest of the fields are authentic; check business rules.

  // auth_date: present and not stale
  const authDateRaw = params.get('auth_date')
  if (!authDateRaw) return { ok: false, reason: 'malformed' }

  const authDateTs = Number(authDateRaw)
  if (!Number.isSafeInteger(authDateTs) || authDateTs <= 0) return { ok: false, reason: 'malformed' }

  const now = Math.floor(Date.now() / 1000)
  // Telegram signs auth_date, but do not allow a future-dated payload to extend
  // its own validity indefinitely if a client/device clock is badly wrong.
  if (authDateTs > now + 60 || now - authDateTs > maxAge) {
    return { ok: false, reason: 'expired' }
  }

  const authDate = new Date(authDateTs * 1000)

  // user: present and parseable with a numeric id
  const userRaw = params.get('user')
  if (!userRaw) return { ok: false, reason: 'no_user' }

  let user: TelegramUser
  try {
    const parsed: unknown = JSON.parse(userRaw)
    const p = typeof parsed === 'object' && parsed !== null
      ? parsed as Record<string, unknown>
      : null
    if (
      !p ||
      typeof p.id !== 'number' ||
      !Number.isSafeInteger(p.id) ||
      p.id <= 0
    ) {
      return { ok: false, reason: 'no_user' }
    }
    user = {
      id: p.id,
      ...(typeof p.first_name === 'string' && { firstName: p.first_name }),
      ...(typeof p.last_name === 'string' && { lastName: p.last_name }),
      ...(typeof p.username === 'string' && { username: p.username }),
      ...(typeof p.language_code === 'string' && { languageCode: p.language_code }),
      ...(typeof p.is_premium === 'boolean' && { isPremium: p.is_premium }),
      ...(typeof p.photo_url === 'string' && { photoUrl: p.photo_url }),
    }
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  return { ok: true, user, authDate }
}
