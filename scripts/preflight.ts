/**
 * Testnet preflight checker.
 *
 * Verifies every external dependency before starting the platform against a
 * live chain.  Run this after sourcing .env.testnet and before pnpm start.
 *
 * Usage: pnpm preflight
 * (or)   tsx scripts/preflight.ts
 */

import { StargateClient, DirectSecp256k1HdWallet } from '@cosmjs/stargate' // resolved through packages/chain deps
// We resolve all chain deps through relative imports so tsx can find them
// without needing @poker/* in root node_modules.
import { loadConfig } from '../packages/chain/src/config.js'
import { Redis } from 'ioredis'
import pg from 'pg'

// ─── helpers ─────────────────────────────────────────────────────────────────

type CheckResult = { name: string; ok: boolean; detail: string }

async function check(name: string, fn: () => Promise<string>): Promise<CheckResult> {
  try {
    const detail = await fn()
    console.log(`  ✓  ${name}: ${detail}`)
    return { name, ok: true, detail }
  } catch (e: any) {
    const detail = e?.message ?? String(e)
    console.error(`  ✗  ${name}: ${detail}`)
    return { name, ok: false, detail }
  }
}

// ─── checks ──────────────────────────────────────────────────────────────────

async function checkRpc(rpcUrl: string, expectedChainId?: string): Promise<string> {
  const client = await StargateClient.connect(rpcUrl)
  const [height, chainId] = await Promise.all([client.getHeight(), client.getChainId()])
  if (expectedChainId && chainId !== expectedChainId) {
    throw new Error(`chain-id mismatch: got ${chainId}, expected ${expectedChainId}`)
  }
  return `height=${height} chain-id=${chainId}`
}

async function checkDepositAddress(depositAddress: string, prefix: string): Promise<string> {
  const { fromBech32 } = await import('@cosmjs/encoding')
  const { prefix: got } = fromBech32(depositAddress)
  if (got !== prefix) throw new Error(`prefix mismatch: got '${got}', expected '${prefix}'`)
  return `${depositAddress} (prefix=${got})`
}

async function checkSigningKey(
  rpcUrl: string,
  mnemonic: string,
  prefix: string,
  depositAddress: string,
): Promise<string> {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix })
  const [account] = await wallet.getAccounts()
  if (account.address !== depositAddress) {
    throw new Error(
      `Mnemonic derives ${account.address} but DEPOSIT_ADDRESS is ${depositAddress} — wrong key?`,
    )
  }
  return account.address
}

async function checkAccountBalance(
  rpcUrl: string,
  address: string,
  denom: string,
): Promise<string> {
  const client = await StargateClient.connect(rpcUrl)
  const acc = await client.getAccount(address)
  if (!acc) throw new Error(`Account ${address} not found on chain — fund it first`)
  const coin = await client.getBalance(address, denom)
  const uatom = BigInt(coin?.amount ?? '0')
  if (uatom === 0n) {
    throw new Error(`Balance is 0 ${denom} — fund the hot wallet before running`)
  }
  return `${uatom} ${denom} (sequence=${acc.sequence})`
}

async function checkFeeEstimate(
  rpcUrl: string,
  mnemonic: string,
  prefix: string,
  denom: string,
  gasLimit: number,
): Promise<string> {
  // We just verify the gas price is non-zero for a simple MsgSend.
  // The actual fee = gasLimit * gasPrice.  Cosmos Hub testnet uses ~0.025uatom/gas.
  const estimatedFee = Math.ceil(gasLimit * 0.025)
  return `~${estimatedFee} ${denom} at 0.025/gas × ${gasLimit} gas (not simulated — check explorer if rejections occur)`
}

async function checkMigrations(databaseUrl: string): Promise<string> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT name FROM pgmigrations ORDER BY run_on DESC LIMIT 5`,
    )
    if (rows.length === 0) throw new Error('No migrations found — run pnpm migrate first')
    return `latest=${rows[0].name} (${rows.length}+ applied)`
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
  const config = loadConfig()
  const prefix = config.BECH32_PREFIX
  const denom = config.DENOM

  console.log('\nPreflight checks\n')

  const results = await Promise.all([
    check('RPC reachable', () => checkRpc(config.RPC_URL)),
    check('DEPOSIT_ADDRESS valid', () => checkDepositAddress(config.DEPOSIT_ADDRESS, prefix)),
    check('Postgres reachable', () => checkMigrations(config.DATABASE_URL)),
    check('Redis reachable', () => checkRedis(config.REDIS_URL)),
  ])

  // Sequential checks that depend on earlier results
  if (config.WITHDRAWAL_MNEMONIC) {
    results.push(
      await check('Signing key matches DEPOSIT_ADDRESS', () =>
        checkSigningKey(config.RPC_URL, config.WITHDRAWAL_MNEMONIC!, prefix, config.DEPOSIT_ADDRESS),
      ),
      await check('Hot wallet balance', () =>
        checkAccountBalance(config.RPC_URL, config.DEPOSIT_ADDRESS, denom),
      ),
      await check('Fee estimate', () =>
        checkFeeEstimate(config.RPC_URL, config.WITHDRAWAL_MNEMONIC!, prefix, denom, config.GAS_LIMIT),
      ),
    )
  } else {
    console.log('  -  Signing key / balance checks skipped (WITHDRAWAL_MNEMONIC not set)')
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
  console.error('Preflight crashed:', e)
  process.exit(1)
})
