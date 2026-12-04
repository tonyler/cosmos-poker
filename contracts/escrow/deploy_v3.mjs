/**
 * Deploy poker-escrow v3 to Cosmos Hub mainnet.
 * Usage: node deploy_v3.mjs
 */
import { readFileSync } from 'node:fs'
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'

const RPC_URL = process.env.RPC_URL || 'https://rpc.cosmos.directory/cosmoshub'
const MNEMONIC = process.env.WITHDRAWAL_MNEMONIC
const DENOM = process.env.DENOM || 'uatom'
const BECH32_PREFIX = process.env.BECH32_PREFIX || 'cosmos'

if (!MNEMONIC) { console.error('WITHDRAWAL_MNEMONIC required'); process.exit(1) }

const wallet = await DirectSecp256k1HdWallet.fromMnemonic(MNEMONIC, { prefix: BECH32_PREFIX })
const [account] = await wallet.getAccounts()
console.log('Operator:', account.address)

const client = await SigningCosmWasmClient.connectWithSigner(RPC_URL, wallet, {
  gasPrice: GasPrice.fromString(`0.025${DENOM}`),
})

const balance = await client.getBalance(account.address, DENOM)
console.log('Balance:', balance.amount, balance.denom)

// 1. Upload wasm
const wasm = readFileSync(new URL('./poker_escrow_v3.wasm', import.meta.url))
console.log('Uploading wasm (%d bytes)...', wasm.length)
const uploadResult = await client.upload(account.address, wasm, 'auto')
console.log('Code ID:', uploadResult.codeId, 'TxHash:', uploadResult.transactionHash)

// 2. Instantiate
const instantiateMsg = { operator: account.address, denom: DENOM }
console.log('Instantiating with:', instantiateMsg)
const instantiateResult = await client.instantiate(
  account.address, uploadResult.codeId, instantiateMsg, 'poker-escrow-v3', 'auto',
)
console.log('Contract:', instantiateResult.contractAddress)
console.log('TxHash:', instantiateResult.transactionHash)
console.log('\nDone! Update .env ESCROW_CONTRACT=' + instantiateResult.contractAddress)
