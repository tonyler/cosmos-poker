import { z } from 'zod'
import { ATOM_DENOM, COSMOS_ADDRESS_PREFIX, COSMOS_HUB_CHAIN_ID } from '@poker/chain'

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  DEPOSIT_ADDRESS: z.string().min(1),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'silent']).default('info'),
  /**
   * Internal HTTP base URL of the gateway management API.
   * When running API and Gateway as separate processes, set this to the
   * gateway's management port (default http://127.0.0.1:4001).
   * When running in-process (combined server / tests), leave empty and
   * pass onSngStarted directly to buildApp().
   */
  GATEWAY_MGMT_URL: z.string().default('http://127.0.0.1:4001'),
  /** Shared secret for the gateway management API. Must match GATEWAY_MGMT_SECRET on the gateway. */
  GATEWAY_MGMT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(16).optional()),
  /** Turn timeout forwarded to the table engine (ms). */
  TURN_TIMEOUT_MS: z.coerce.number().int().default(45_000),
  /** Brief server-owned pause after each street is dealt. */
  STREET_TRANSITION_MS: z.coerce.number().int().nonnegative().default(1_000),
  /** Server-owned result display time before the next hand begins. */
  SHOWDOWN_TRANSITION_MS: z.coerce.number().int().nonnegative().default(2_500),
  /** Opens the admin page (/api/admin) and its API. Unset: there is no admin page.
   *  Make it long and random, e.g. `openssl rand -hex 32`. */
  ADMIN_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
  /** Cosmos RPC URL. When set, the solvency cron starts in-process. */
  RPC_URL: z.string().url().optional(),
  /** How often to run the solvency check (ms). Default: 5 min. */
  SOLVENCY_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  /** Alert threshold: drift (uatom) must exceed this before notifier fires. Default: 0 (any drift). */
  SOLVENCY_DRIFT_THRESHOLD: z.coerce.number().int().nonnegative().default(0),
  CHAIN_ID: z.string().default(COSMOS_HUB_CHAIN_ID),
  BECH32_PREFIX: z.string().default(COSMOS_ADDRESS_PREFIX),
  DENOM: z.string().default(ATOM_DENOM),
  /** CosmWasm escrow contract address. When set, paid games use on-chain escrow
   *  instead of memo-based deposits. Deploy on a CosmWasm chain (Neutron, etc.). */
  ESCROW_CONTRACT: z.string().optional(),
  MIN_WITHDRAWAL_UATOM: z.coerce.number().int().positive().default(20_000),
  WITHDRAWAL_FEE_UATOM: z.coerce.number().int().nonnegative().default(2_500),
  MAX_PENDING_PER_USER: z.coerce.number().int().positive().default(3),
  /** Only enable withdrawal requests when the signing worker is configured. */
  WITHDRAWALS_ENABLED: z.enum(['true', 'false']).transform(v => v === 'true').default('false'),
  /** Skip balance checks so anyone can register for SNGs without a deposit. For testing only. */
  FREE_PLAY: z.enum(['true', 'false']).transform(v => v === 'true').default('false'),
})

export type Config = z.infer<typeof schema>

/** Validate env vars at startup. Crashes loudly on missing/invalid values. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env)
  if (!result.success) {
    console.error('[config] Missing or invalid environment variables:')
    console.error(result.error.flatten().fieldErrors)
    process.exit(1)
  }
  if (result.data.WITHDRAWALS_ENABLED && result.data.FREE_PLAY) {
    console.error('[config] FREE_PLAY must be false when WITHDRAWALS_ENABLED is true')
    process.exit(1)
  }
  if (result.data.NODE_ENV === 'production' && result.data.FREE_PLAY) {
    console.error('[config] FREE_PLAY must not be enabled in production')
    process.exit(1)
  }
  return result.data
}
