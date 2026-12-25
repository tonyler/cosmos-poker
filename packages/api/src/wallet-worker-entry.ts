// Separate isolated process. Only this process loads WALLET_SIGNER_MNEMONIC
// and WALLET_SPONSOR_MNEMONIC from .env.wallet-worker (never API or gateway).
import pg from 'pg'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCosmosFeegrantAdapter, createCosmosSigningAdapter, createWalletRpc } from '@poker/chain'
import { loadConfig } from './config.js'
import { walletTick } from './wallet-worker.js'

const config = loadConfig()
const p = config.walletPolicy
const signerSecret = process.env.WALLET_SIGNER_MNEMONIC
const sponsorSecret = process.env.WALLET_SPONSOR_MNEMONIC
if (!p || !config.RPC_URL || !signerSecret || !sponsorSecret) {
  throw new Error('Wallet worker disabled or missing isolated wallet/sponsor keys')
}
const rpc = await createWalletRpc(config.RPC_URL, p)
const signer = await createCosmosSigningAdapter(config.RPC_URL, signerSecret, {
  chainId: p.chainId,
  denom: p.denom,
  bech32Prefix: p.prefix,
  gasLimit: Number(p.gas),
  feeGranter: p.sponsor,
})
if (signer.fromAddress !== p.address) {
  throw new Error('Escrow signer mnemonic does not match WALLET_ESCROW_ADDRESS')
}
const feegrant = await createCosmosFeegrantAdapter(config.RPC_URL, sponsorSecret, p)
const pool = new pg.Pool({ connectionString: config.DATABASE_URL })
while (true) {
  try {
    await walletTick(pool, p, rpc, signer, feegrant)
  } catch {
    console.error('Wallet reconciliation, feegrant or payment pending. Check worker, journal and chain before retrying.')
  }
  await sleep(6000)
}
