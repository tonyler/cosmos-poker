import { z } from 'zod'
import { ATOM_DENOM, COSMOS_ADDRESS_PREFIX, COSMOS_HUB_CHAIN_ID } from './network.js'

const schema = z.object({
  RPC_URL: z.string().url(),
  DEPOSIT_ADDRESS: z.string().regex(/^[a-z]+1[a-z0-9]{38,58}$/, 'Must be a valid bech32 address'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  // About one Cosmos block. Each poll is one getHeight plus one indexed
  // search, so this costs little and credits a deposit within seconds.
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(6_000),
  // Withdrawal worker
  MIN_WITHDRAWAL_UATOM: z.coerce.number().int().positive().default(20_000),
  WITHDRAWAL_FEE_UATOM: z.coerce.number().int().nonnegative().default(2_500),
  MAX_PENDING_PER_USER: z.coerce.number().int().positive().default(3),
  WITHDRAWAL_POLL_MS: z.coerce.number().int().positive().default(3_000),
  WITHDRAWAL_POLL_TRIES: z.coerce.number().int().positive().default(20),
  WITHDRAWAL_MNEMONIC: z.string().optional(),
  CHAIN_ID: z.string().default(COSMOS_HUB_CHAIN_ID),
  BECH32_PREFIX: z.string().default(COSMOS_ADDRESS_PREFIX),
  DENOM: z.string().default(ATOM_DENOM),
  /** Fixed gas limit for a MsgSend withdrawal. Default: 100 000. */
  GAS_LIMIT: z.coerce.number().int().positive().default(100_000),
  /** CosmWasm escrow contract address. When set, paid games use on-chain escrow. */
  ESCROW_CONTRACT: z.string().optional(),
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
