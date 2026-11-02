import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyInitData, type TelegramUser } from '../src/initdata.js'

// ─── Test fixture helpers ─────────────────────────────────────────────────────

// Dummy token — not a real bot token; only used for generating test fixtures.
const BOT_TOKEN = 'test:1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

/** Build a properly signed initData string from the given fields. */
function signInitData(
  fields: Record<string, string>,
  withToken = BOT_TOKEN,
): string {
  const pairs = Object.entries(fields)
    .filter(([k]) => k !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n')
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(withToken).digest()
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex')

  const params = new URLSearchParams(fields)
  params.set('hash', hash)
  return params.toString()
}

const VALID_USER: TelegramUser = { id: 99999, firstName: 'Test' }

/** Returns field map for a fresh (non-expired) initData payload. */
function freshFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: VALID_USER.id, first_name: VALID_USER.firstName }),
    ...overrides,
  }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('verifyInitData', () => {
  describe('happy path', () => {
    it('correctly signed fixture returns ok=true with parsed user', () => {
      const initData = signInitData(freshFields())
      const result = verifyInitData(initData, BOT_TOKEN)

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.user.id).toBe(VALID_USER.id)
      expect(result.user.firstName).toBe(VALID_USER.firstName)
      expect(result.authDate).toBeInstanceOf(Date)
    })

    it('maps all optional user fields', () => {
      const userJson = JSON.stringify({
        id: 1,
        first_name: 'A',
        last_name: 'B',
        username: 'ab',
        language_code: 'en',
        is_premium: true,
      })
      const initData = signInitData(freshFields({ user: userJson }))
      const result = verifyInitData(initData, BOT_TOKEN)

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.user).toMatchObject({
        id: 1, firstName: 'A', lastName: 'B',
        username: 'ab', languageCode: 'en', isPremium: true,
      })
    })
  })

  describe('hash failures', () => {
    it('returns bad_hash when a field value is tampered', () => {
      const initData = signInitData(freshFields())
      // Swap the user id from 99999 to 1 after signing
      const tampered = initData.replace(
        encodeURIComponent(`"id":${VALID_USER.id}`),
        encodeURIComponent('"id":1'),
      )
      const result = verifyInitData(tampered, BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad_hash')
    })

    it('returns bad_hash when hash itself is tampered', () => {
      const initData = signInitData(freshFields())
      const params = new URLSearchParams(initData)
      // Flip the last two hex chars of the hash
      const goodHash = params.get('hash')!
      params.set('hash', goodHash.slice(0, -2) + 'ff')
      const result = verifyInitData(params.toString(), BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad_hash')
    })

    it('returns bad_hash when signed with a different bot token', () => {
      const initData = signInitData(freshFields(), 'wrong-token')
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad_hash')
    })

    it('returns bad_hash for a non-hex hash string', () => {
      const initData = signInitData(freshFields())
      const params = new URLSearchParams(initData)
      params.set('hash', 'not-valid-hex!')
      const result = verifyInitData(params.toString(), BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad_hash')
    })
  })

  describe('expiry', () => {
    it('returns expired when auth_date is older than maxAge', () => {
      const staleTs = Math.floor(Date.now() / 1000) - 7200 // 2 h ago
      const initData = signInitData(freshFields({ auth_date: String(staleTs) }))
      const result = verifyInitData(initData, BOT_TOKEN, { maxAgeSeconds: 3600 })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('expired')
    })

    it('accepts auth_date within maxAge', () => {
      const recentTs = Math.floor(Date.now() / 1000) - 1800 // 30 min ago
      const initData = signInitData(freshFields({ auth_date: String(recentTs) }))
      const result = verifyInitData(initData, BOT_TOKEN, { maxAgeSeconds: 3600 })
      expect(result.ok).toBe(true)
    })

    it('rejects a future auth_date beyond allowed clock skew', () => {
      const futureTs = Math.floor(Date.now() / 1000) + 61
      const initData = signInitData(freshFields({ auth_date: String(futureTs) }))
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result).toEqual({ ok: false, reason: 'expired' })
    })
  })

  describe('malformed / missing fields', () => {
    it('returns malformed when hash field is absent', () => {
      const params = new URLSearchParams(freshFields())
      // Deliberately omit hash (don't call signInitData)
      const result = verifyInitData(params.toString(), BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('malformed')
    })

    it('returns no_user when user field is absent', () => {
      // Sign without user field
      const fields = { auth_date: String(Math.floor(Date.now() / 1000)) }
      const initData = signInitData(fields)
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('no_user')
    })

    it('returns malformed when user field is not valid JSON', () => {
      const initData = signInitData(freshFields({ user: 'not-json{' }))
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('malformed')
    })

    it('returns no_user when user JSON has no numeric id', () => {
      const initData = signInitData(freshFields({ user: JSON.stringify({ id: 'string-id' }) }))
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('no_user')
    })
  })

  describe('input ordering & escaping', () => {
    it('field ordering in the query string does not affect the result', () => {
      const fields = freshFields({ query_id: 'order-test' })
      const initDataA = signInitData(fields)

      // Reverse the parameter order
      const paramsA = new URLSearchParams(initDataA)
      const paramsB = new URLSearchParams()
      for (const [k, v] of [...paramsA.entries()].reverse()) paramsB.set(k, v)
      const initDataB = paramsB.toString()

      expect(verifyInitData(initDataA, BOT_TOKEN).ok).toBe(true)
      expect(verifyInitData(initDataB, BOT_TOKEN).ok).toBe(true)
    })

    it('value containing "=" still verifies', () => {
      // "=" in a value is percent-encoded by URLSearchParams; our algo round-trips it correctly
      const initData = signInitData(freshFields({ start_param: 'base64==padding==' }))
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result.ok).toBe(true)
    })

    it('value containing "\\n" still verifies', () => {
      // "\n" in a value is percent-encoded; our algo round-trips it correctly.
      // (The ambiguity with the data_check_string separator is harmless since
      // both sign and verify go through the same URLSearchParams decode path.)
      const initData = signInitData(freshFields({ start_param: 'line1\nline2' }))
      const result = verifyInitData(initData, BOT_TOKEN)
      expect(result.ok).toBe(true)
    })
  })
})
