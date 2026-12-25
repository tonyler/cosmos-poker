import type { Event } from '@cosmjs/stargate'
import { txHashFromBytes } from './signing.js'
import { decodeTxRaw } from '@cosmjs/proto-signing'
import { MsgSend, MsgMultiSend } from 'cosmjs-types/cosmos/bank/v1beta1/tx.js'
import { ATOM_DENOM, COSMOS_HUB_CHAIN_ID, connectCosmosHub } from './network.js'
import type { RpcAdapter, BalanceAdapter, Transfer, TxData, TxMessage } from './types.js'

/** Connect to the Cosmos RPC and return a testable adapter. */
export async function createRpcAdapter(
  rpcUrl: string,
  chainId = COSMOS_HUB_CHAIN_ID,
  denom = ATOM_DENOM,
): Promise<RpcAdapter & BalanceAdapter> {
  const client = await connectCosmosHub(rpcUrl, chainId)
  return {
    getHeight: () => client.getHeight(),
    getIncomingTxs: async (afterHeight, throughHeight, recipient) => {
      // `txSearchAll` (used by CosmJS searchTx) paginates internally. Constrain
      // both bounds so a transaction arriving during this poll belongs to the
      // next cursor interval instead of being accidentally skipped.
      const txs = await client.searchTx(
        `transfer.recipient='${recipient}' AND tx.height>${afterHeight} AND tx.height<=${throughHeight}`,
      )
      return txs.map(indexedTxToTxData)
    },
    getBalance: async (address: string) => {
      const coin = await client.getBalance(address, denom)
      return BigInt(coin?.amount ?? '0')
    },
  }
}

/** Check a single tx by hash without keeping a long-lived client open. */
export async function checkTxByHash(
  rpcUrl: string,
  hash: string,
): Promise<{ found: boolean; code: number | undefined }> {
  const client = await connectCosmosHub(rpcUrl, COSMOS_HUB_CHAIN_ID)
  try {
    const tx = await client.getTx(hash)
    if (!tx) return { found: false, code: undefined }
    return { found: true, code: tx.code }
  } finally {
    client.disconnect()
  }
}

/** Every `transfer` event, pairing the i-th recipient with the i-th sender and amount. */
function transfersOf(events: readonly Event[]): Transfer[] {
  const out: Transfer[] = []
  for (const e of events) {
    if (e.type !== 'transfer') continue
    const all = (key: string) => e.attributes.filter((a) => a.key === key).map((a) => a.value)
    const senders = all('sender')
    const amounts = all('amount')
    all('recipient').forEach((recipient, i) =>
      out.push({ recipient, sender: senders[i] ?? '', amount: amounts[i] ?? '' }))
  }
  return out
}

function indexedTxToTxData(tx: {
  hash: string
  code: number
  height: number
  tx: Uint8Array
  events: readonly Event[]
}): TxData {
  if (txHashFromBytes(tx.tx) !== tx.hash) throw new Error('RPC transaction mismatch')
  const decoded = decodeTxRaw(tx.tx)
  const messages: TxMessage[] = decoded.body.messages.map((msg) => {
    if (msg.typeUrl === '/cosmos.bank.v1beta1.MsgSend') {
      const m = MsgSend.decode(msg.value)
      return { typeUrl: msg.typeUrl, fromAddress: m.fromAddress, toAddress: m.toAddress, amount: m.amount }
    }
    if (msg.typeUrl === '/cosmos.bank.v1beta1.MsgMultiSend') {
      const m = MsgMultiSend.decode(msg.value)
      return { typeUrl: msg.typeUrl, inputs: m.inputs, outputs: m.outputs }
    }
    return { typeUrl: msg.typeUrl }
  })
  return {
    hash: tx.hash, code: tx.code, height: tx.height, memo: decoded.body.memo, messages,
    transfers: transfersOf(tx.events),
  }
}
