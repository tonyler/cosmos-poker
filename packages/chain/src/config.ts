import { z } from 'zod'

const schema = z.object({
  RPC_URL: z.string().url(),
  DEPOSIT_ADDRESS: z.string().min(1),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(6_000),
  BATCH_SIZE: z.coerce.number().int().positive().default(20),
  BATCH_DELAY_MS: z.coerce.number().int().nonnegative().default(200),
  // Withdrawal worker
  MIN_WITHDRAWAL_UATOM: z.coerce.number().int().positive().default(1_000_000),
  WITHDRAWAL_FEE_UATOM: z.coerce.number().int().nonnegative().default(2_500),
  MAX_PENDING_PER_USER: z.coerce.number().int().positive().default(3),
  WITHDRAWAL_POLL_MS: z.coerce.number().int().positive().default(3_000),
  WITHDRAWAL_POLL_TRIES: z.coerce.number().int().positive().default(20),
  WITHDRAWAL_MNEMONIC: z.string().optional(),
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
