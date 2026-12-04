/**
 * Instantiate poker-escrow v3 from already-uploaded Code ID.
 * Usage: CODE_ID=866 node instantiate_v3.mjs
 */
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'

const RPC_URL = process.env.RPC_URL || 'https://rpc.cosmos.directory/cosmoshub'
const MNEMONIC = process.env.WITHDRAWAL_MNEMONIC
const DENOM = process.env.DENOM || 'uatom'
const BECH32_PREFIX = process.env.BECH32_PREFIX || 'cosmos'
const CODE_ID = Number(process.env.CODE_ID || 866)

if (!MNEMONIC) { console.error('WITHDRAWAL_MNEMONIC required'); process.exit(1) }

const wallet = await DirectSecp256k1HdWallet.fromMnemonic(MNEMONIC, { prefix: BECH32_PREFIX })
const [account] = await wallet.getAccounts()
console.log('Operator:', account.address)

const client = await SigningCosmWasmClient.connectWithSigner(RPC_URL, wallet, {
  gasPrice: GasPrice.fromString(`0.025${DENOM}`),
})

const balance = await client.getBalance(account.address, DENOM)
console.log('Balance:', balance.amount, balance.denom)

const instantiateMsg = { operator: account.address, denom: DENOM }
console.log('Instantiating Code ID %d with:', CODE_ID, instantiateMsg)
const result = await client.instantiate(
  account.address, CODE_ID, instantiateMsg, 'poker-escrow-v3', 'auto',
)
console.log('Contract:', result.contractAddress)
console.log('TxHash:', result.transactionHash)
console.log('\nUpdate .env ESCROW_CONTRACT=' + result.contractAddress)
