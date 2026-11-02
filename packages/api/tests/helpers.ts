import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import type { Config } from '../src/config.js'

// ─── initData signing ────────────────────────────────────────────────────────

export const TEST_BOT_TOKEN = 'test:9999999999:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
export const TEST_DEPOSIT_ADDRESS = 'cosmos1testdeposit000000000000000000000'

/** Build a properly HMAC-signed initData string. Never use a real bot token in tests. */
export function signInitData(
  fields: Record<string, string>,
  token = TEST_BOT_TOKEN,
): string {
  const pairs = Object.entries(fields)
    .filter(([k]) => k !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n')
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex')
  const params = new URLSearchParams(fields)
  params.set('hash', hash)
  return params.toString()
}

/** Make fresh (non-expired) initData for a given Telegram user id. */
export function makeInitData(telegramId: number, extra: Record<string, string> = {}): string {
  return signInitData({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: telegramId, first_name: 'Test' }),
    ...extra,
  })
}

// ─── App factory ─────────────────────────────────────────────────────────────

export function makeConfig(databaseUrl: string, redisUrl: string): Config {
  return {
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
    DEPOSIT_ADDRESS: TEST_DEPOSIT_ADDRESS,
    PORT: 3000,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    // In unit tests, SNG registration never fully fills so this URL is never
    // actually called. The e2e suite wires onSngStarted in-process instead.
    GATEWAY_MGMT_URL: 'http://127.0.0.1:4001',
    TURN_TIMEOUT_MS: 30_000,
    SOLVENCY_INTERVAL_MS: 300_000,
    SOLVENCY_DRIFT_THRESHOLD: 0,
    BECH32_PREFIX: 'cosmos',
    MIN_WITHDRAWAL_UATOM: 1_000_000,
    WITHDRAWAL_FEE_UATOM: 2_500,
    MAX_PENDING_PER_USER: 3,
    WITHDRAWALS_ENABLED: true,
    // RPC_URL intentionally absent — solvency cron does not start in tests
  }
}

export async function buildTestApp(databaseUrl: string, redisUrl: string): Promise<FastifyInstance> {
  return buildApp(makeConfig(databaseUrl, redisUrl))
}

// ─── Session helper ───────────────────────────────────────────────────────────

/** POST /api/session and return the token; throws if response is not 2xx. */
export async function login(app: FastifyInstance, telegramId: number): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/session',
    payload: { initData: makeInitData(telegramId) },
  })
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.statusCode} ${res.payload}`)
  return (JSON.parse(res.payload) as { token: string }).token
}
