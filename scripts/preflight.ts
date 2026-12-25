/**
 * Cosmos Hub mainnet preflight.
 *
 * Verifies external dependencies, isolated wallet-worker key derivation, and
 * on-chain x/feegrant allowance before starting the platform.
 * Never prints mnemonics or secrets.
 *
 * Usage: pnpm preflight
 * (or)   tsx scripts/preflight.ts
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { loadConfig } from '../packages/chain/src/config.js'
import { COSMOS_HUB_CHAIN_ID, connectCosmosHub } from '../packages/chain/src/network.js'
import { walletPolicy, type WalletPolicy } from '../packages/chain/src/wallet.js'
import { isStrictEscrowSendAllowance, queryFeegrantAllowance } from '../packages/chain/src/wallet-feegrant.js'
import { Redis } from 'ioredis'
import pg from 'pg'

// ─── helpers ─────────────────────────────────────────────────────────────────

type CheckResult = { name: string; ok: boolean; detail: string }

async function check(name: string, fn: () => Promise<string>): Promise<CheckResult> {
  try {
    const detail = await fn()
    console.log(`  ✓  ${name}: ${detail}`)
    return { name, ok: true, detail }
  } catch (e: unknown) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error(`  ✗  ${name}: ${detail}`)
    return { name, ok: false, detail }
  }
}

function loadOptionalEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {}
  return parseEnv(fs.readFileSync(filePath, 'utf8')) as Record<string, string>
}

// ─── checks ──────────────────────────────────────────────────────────────────

async function checkRpc(rpcUrl: string): Promise<string> {
  const client = await connectCosmosHub(rpcUrl, COSMOS_HUB_CHAIN_ID)
  try {
    return `height=${await client.getHeight()} chain-id=${COSMOS_HUB_CHAIN_ID}`
  } finally {
    client.disconnect()
  }
}

async function checkAddressPrefix(address: string, prefix: string): Promise<string> {
  const { fromBech32 } = await import('@cosmjs/encoding')
  const { prefix: got } = fromBech32(address)
  if (got !== prefix) throw new Error(`prefix mismatch: got '${got}', expected '${prefix}'`)
  return `${address} (prefix=${got})`
}

async function checkSigningKey(mnemonic: string, prefix: string, expectedAddress: string): Promise<string> {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix })
  const [account] = await wallet.getAccounts()
  if (account.address !== expectedAddress) {
    throw new Error(`Derived ${account.address}, expected ${expectedAddress}`)
  }
  return `${account.address} (verified)`
}

async function checkAccountBalance(
  rpcUrl: string,
  address: string,
  denom: string,
  minRequired = 1n,
): Promise<string> {
  const client = await connectCosmosHub(rpcUrl, COSMOS_HUB_CHAIN_ID)
  try {
    const acc = await client.getAccount(address)
    if (!acc) throw new Error(`Account ${address} not found on chain — fund it first`)
    const coin = await client.getBalance(address, denom)
    const uatom = BigInt(coin.amount)
    if (uatom < minRequired) {
      throw new Error(`Balance is ${uatom} ${denom}, below required minimum ${minRequired} ${denom}`)
    }
    return `${uatom} ${denom} (sequence=${acc.sequence})`
  } finally {
    client.disconnect()
  }
}

async function checkOnChainFeegrant(rpcUrl: string, policy: WalletPolicy): Promise<string> {
  const grant = await queryFeegrantAllowance(rpcUrl, policy.sponsor, policy.address)
  if (!grant) {
    throw new Error(
      `No x/feegrant from ${policy.sponsor} to ${policy.address} — fund sponsor and run: tsx scripts/setup-feegrant.ts`,
    )
  }
  if (!isStrictEscrowSendAllowance(grant, policy)) {
    throw new Error(
      `Invalid or expired x/feegrant for ${policy.address} — run: tsx scripts/setup-feegrant.ts`,
    )
  }
  return `${policy.sponsor} -> ${policy.address} (AllowedMsgAllowance MsgSend active)`
}

async function checkMigrations(databaseUrl: string, requireWalletMigrations: boolean): Promise<string> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT name FROM pgmigrations ORDER BY run_on DESC`,
    )
    if (rows.length === 0) throw new Error('No migrations found — run pnpm migrate first')
    if (requireWalletMigrations) {
      const names = new Set(rows.map((r) => r.name))
      for (const required of ['011_wallet_escrow', '012_wallet_feegrants', '013_wallet_game_registry']) {
        if (![...names].some((n) => n.startsWith(required))) {
          throw new Error(`Missing migration ${required} — run pnpm migrate first`)
        }
      }
    }
    return `latest=${rows[0].name} (${rows.length} applied)`
  } finally {
    await pool.end()
  }
}

async function checkRedis(redisUrl: string): Promise<string> {
  const redis = new Redis(redisUrl, { lazyConnect: true, connectTimeout: 3000 })
  try {
    await redis.connect()
    const pong = await redis.ping()
    if (pong !== 'PONG') throw new Error(`unexpected PING response: ${pong}`)
    return 'PONG'
  } finally {
    redis.disconnect()
  }
}

// ─── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const root = path.resolve(import.meta.dirname, '..')
  const workerEnvPath = process.env.WALLET_WORKER_ENV_FILE || path.join(root, '.env.wallet-worker')
  const workerEnv = loadOptionalEnvFile(workerEnvPath)

  const config = loadConfig()
  const prefix = config.BECH32_PREFIX
  const denom = config.DENOM

  console.log('\nPreflight checks\n')

  const walletEnabled = process.env.WALLET_ESCROW_ENABLED === 'true'
  const results = await Promise.all([
    check('Cosmos Hub mainnet RPC', () => checkRpc(config.RPC_URL)),
    check('DEPOSIT_ADDRESS valid', () => checkAddressPrefix(config.DEPOSIT_ADDRESS, prefix)),
    check('Postgres reachable & migrations', () => checkMigrations(config.DATABASE_URL, walletEnabled)),
    check('Redis reachable', () => checkRedis(config.REDIS_URL)),
    check('No retired CosmWasm/faucet flags on cosmoshub-4', async () => {
      if (process.env.ESCROW_CONTRACT) throw new Error('ESCROW_CONTRACT must be unset')
      if (process.env.FAUCET_URL) throw new Error('FAUCET_URL must be unset on cosmoshub-4')
      if (process.env.FREE_PLAY === 'true') throw new Error('FREE_PLAY must be false on cosmoshub-4')
      return 'clean'
    }),
  ])

  if (walletEnabled) {
    let policy: WalletPolicy | undefined
    results.push(
      await check('Wallet escrow policy & addresses', async () => {
        policy = walletPolicy(process.env, config)
        if (!policy) throw new Error('WALLET_ESCROW_ENABLED is true but policy returned undefined')
        return `escrow=${policy.address} granter=${policy.sponsor} startHeight=${policy.startHeight}`
      }),
    )

    if (policy) {
      const p = policy
      results.push(
        await check('Isolated .env.wallet-worker file present', async () => {
          if (!fs.existsSync(workerEnvPath)) {
            throw new Error(`Missing isolated worker env file: ${workerEnvPath}`)
          }
          if (process.env.WALLET_SIGNER_MNEMONIC || process.env.WALLET_SPONSOR_MNEMONIC) {
            throw new Error('Wallet/sponsor mnemonics must NOT be exported in the shared .env/shell')
          }
          return `${path.basename(workerEnvPath)} (isolated from shared env)`
        }),
        await check('Escrow mnemonic derives WALLET_ESCROW_ADDRESS', async () => {
          if (!workerEnv.WALLET_SIGNER_MNEMONIC) {
            throw new Error('WALLET_SIGNER_MNEMONIC missing from .env.wallet-worker')
          }
          return checkSigningKey(workerEnv.WALLET_SIGNER_MNEMONIC, prefix, p.address)
        }),
        await check('Sponsor mnemonic derives WALLET_FEE_GRANTER', async () => {
          if (!workerEnv.WALLET_SPONSOR_MNEMONIC) {
            throw new Error('WALLET_SPONSOR_MNEMONIC missing from .env.wallet-worker')
          }
          return checkSigningKey(workerEnv.WALLET_SPONSOR_MNEMONIC, prefix, p.sponsor)
        }),
        await check('WALLET_FEE_GRANTER balance & min reserve', () =>
          checkAccountBalance(
            config.RPC_URL,
            p.sponsor,
            denom,
            BigInt(p.gasFee) * BigInt(p.feeMinReserveTxs),
          ),
        ),
        await check('On-chain x/feegrant (sponsor -> escrow)', () =>
          checkOnChainFeegrant(config.RPC_URL, p),
        ),
      )
    }
  } else if (config.WITHDRAWAL_MNEMONIC) {
    results.push(
      await check('Legacy signing key matches DEPOSIT_ADDRESS', () =>
        checkSigningKey(config.WITHDRAWAL_MNEMONIC!, prefix, config.DEPOSIT_ADDRESS),
      ),
      await check('Legacy hot wallet balance', () =>
        checkAccountBalance(config.RPC_URL, config.DEPOSIT_ADDRESS, denom),
      ),
    )
    console.log(
      `  - Configured withdrawal fee: ${config.WITHDRAWAL_FEE_UATOM} ${denom} per transaction (gas limit ${config.GAS_LIMIT})`,
    )
  } else {
    console.log('  -  Wallet escrow disabled (WALLET_ESCROW_ENABLED!=true) and WITHDRAWAL_MNEMONIC not set')
  }

  const failures = results.filter((r) => !r.ok)
  console.log()
  if (failures.length === 0) {
    console.log('All checks passed. Ready to run.\n')
    process.exit(0)
  } else {
    console.error(`${failures.length} check(s) failed:\n`)
    failures.forEach((f) => console.error(`  • ${f.name}: ${f.detail}`))
    console.log()
    process.exit(1)
  }
}

main().catch((e) => {
  console.error('Preflight crashed:', e instanceof Error ? e.message : String(e))
  process.exit(1)
})
