import { z } from 'zod'

const schema = z.object({
  RPC_URL: z.string().url(),
  DEPOSIT_ADDRESS: z.string().min(1),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  // Incoming-transfer searches are bounded by the durable cursor, so polling
  // once per minute is sufficient and avoids per-block RPC load.
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  BATCH_SIZE: z.coerce.number().int().positive().default(20),
  BATCH_DELAY_MS: z.coerce.number().int().nonnegative().default(200),
  // Withdrawal worker
  MIN_WITHDRAWAL_UATOM: z.coerce.number().int().positive().default(20_000),
  WITHDRAWAL_FEE_UATOM: z.coerce.number().int().nonnegative().default(2_500),
  MAX_PENDING_PER_USER: z.coerce.number().int().positive().default(3),
  WITHDRAWAL_POLL_MS: z.coerce.number().int().positive().default(3_000),
  WITHDRAWAL_POLL_TRIES: z.coerce.number().int().positive().default(20),
  WITHDRAWAL_MNEMONIC: z.string().optional(),
  /** Bech32 human-readable part for the target chain. Default: cosmos. */
  BECH32_PREFIX: z.string().default('cosmos'),
  /** On-chain denom for deposits and withdrawals. Default: uatom. */
  DENOM: z.string().default('uatom'),
  /** Fixed gas limit for a MsgSend withdrawal. Default: 100 000. */
  GAS_LIMIT: z.coerce.number().int().positive().default(100_000),
})

export type Config = z.infer<typeof schema>

export function loadConfig(env = process.env): Config {
  const result = schema.safeParse(env)
  if (!result.success) {
    console.error('Invalid chain config:', result.error.flatten().fieldErrors)
    process.exit(1)
  }
  return result.data
}
