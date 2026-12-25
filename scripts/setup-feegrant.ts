/**
 * One-shot bootstrap script for the Cosmos Hub x/feegrant AllowedMsgAllowance
 * from WALLET_FEE_GRANTER -> WALLET_ESCROW_ADDRESS.
 *
 * Run once after funding WALLET_FEE_GRANTER with ATOM for community/operator gas:
 *   tsx scripts/setup-feegrant.ts --dry-run
 *   tsx scripts/setup-feegrant.ts
 *
 * Reads public settings from .env and isolated keys ONLY from .env.wallet-worker.
 * Never prints mnemonics or secrets.
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import {
  ATOM_DENOM,
  COSMOS_ADDRESS_PREFIX,
  COSMOS_HUB_CHAIN_ID,
  createCosmosFeegrantAdapter,
  ensureEscrowGrant,
  isStrictEscrowSendAllowance,
  walletPolicy,
} from '@poker/chain'

function loadEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {}
  return parseEnv(fs.readFileSync(filePath, 'utf8')) as Record<string, string>
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const root = path.resolve(import.meta.dirname, '..')
  const mainEnvPath = process.env.ENV_FILE || path.join(root, '.env')
  const workerEnvPath = process.env.WALLET_WORKER_ENV_FILE || path.join(root, '.env.wallet-worker')

  if (!fs.existsSync(mainEnvPath)) {
    throw new Error(`Main env file not found: ${mainEnvPath}`)
  }
  if (!fs.existsSync(workerEnvPath)) {
    throw new Error(`Isolated worker env file not found: ${workerEnvPath}`)
  }

  const mainEnv = loadEnvFile(mainEnvPath)
  const workerEnv = loadEnvFile(workerEnvPath)
  const mergedPublic: Record<string, string | undefined> = {
    ...mainEnv,
    WALLET_ESCROW_ENABLED: 'true',
    WALLET_ESCROW_ADDRESS: workerEnv.WALLET_ESCROW_ADDRESS || mainEnv.WALLET_ESCROW_ADDRESS,
    WALLET_FEE_GRANTER: workerEnv.WALLET_FEE_GRANTER || mainEnv.WALLET_FEE_GRANTER,
    WALLET_START_HEIGHT: workerEnv.WALLET_START_HEIGHT || mainEnv.WALLET_START_HEIGHT,
  }

  const rpcUrl = mergedPublic.RPC_URL
  if (!rpcUrl) throw new Error('RPC_URL is required in .env')

  const policy = walletPolicy(mergedPublic, {
    CHAIN_ID: mergedPublic.CHAIN_ID || COSMOS_HUB_CHAIN_ID,
    DENOM: mergedPublic.DENOM || ATOM_DENOM,
    BECH32_PREFIX: mergedPublic.BECH32_PREFIX || COSMOS_ADDRESS_PREFIX,
    DEPOSIT_ADDRESS: mergedPublic.DEPOSIT_ADDRESS || '',
    RPC_URL: rpcUrl,
  })
  if (!policy) throw new Error('Failed to build WalletPolicy')

  const signerMnemonic = workerEnv.WALLET_SIGNER_MNEMONIC
  const sponsorMnemonic = workerEnv.WALLET_SPONSOR_MNEMONIC
  if (!signerMnemonic || !sponsorMnemonic) {
    throw new Error('WALLET_SIGNER_MNEMONIC and WALLET_SPONSOR_MNEMONIC must be set in .env.wallet-worker')
  }

  // Verify both mnemonics derive their expected public addresses without printing secrets.
  const escrowWallet = await DirectSecp256k1HdWallet.fromMnemonic(signerMnemonic, { prefix: policy.prefix })
  const [escrowAcct] = await escrowWallet.getAccounts()
  if (escrowAcct.address !== policy.address) {
    throw new Error(`WALLET_SIGNER_MNEMONIC derives ${escrowAcct.address}, expected ${policy.address}`)
  }

  const adapter = await createCosmosFeegrantAdapter(rpcUrl, sponsorMnemonic, policy)
  const balance = await adapter.getBalance()
  const existing = await adapter.getAllowance(policy.address)
  const minReserve = BigInt(policy.gasFee) * BigInt(policy.feeMinReserveTxs)

  console.log(`Chain:          ${policy.chainId}`)
  console.log(`Fee granter:    ${policy.sponsor}`)
  console.log(`Escrow grantee: ${policy.address}`)
  console.log(`Granter balance: ${balance} ${policy.denom} (min reserve: ${minReserve} ${policy.denom})`)

  if (isStrictEscrowSendAllowance(existing, policy)) {
    console.log('Escrow MsgSend feegrant is already active and valid. No transaction needed.')
    return
  }

  if (dryRun) {
    console.log(
      existing
        ? '[dry-run] Would atomically revoke stale allowance and grant AllowedMsgAllowance (/cosmos.bank.v1beta1.MsgSend) to escrow.'
        : '[dry-run] Would grant AllowedMsgAllowance (/cosmos.bank.v1beta1.MsgSend) from fee granter to escrow.',
    )
    if (balance < BigInt(policy.gasFee) * 2n) {
      console.error(`Insufficient sponsor balance (${balance} ${policy.denom}). Fund ${policy.sponsor} before running without --dry-run.`)
      process.exit(1)
    }
    return
  }

  const result = await ensureEscrowGrant(policy, adapter)
  if (result.status === 'already_active') {
    console.log('Escrow MsgSend feegrant is already active.')
  } else {
    console.log(`Granted AllowedMsgAllowance (/cosmos.bank.v1beta1.MsgSend) to ${policy.address}`)
    console.log(`Tx hash: ${result.txHash}`)
  }
}

main().catch((err) => {
  console.error('setup-feegrant failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
