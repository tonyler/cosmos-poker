import { StargateClient } from '@cosmjs/stargate'
import { decodeTxRaw } from '@cosmjs/proto-signing'
import { MsgSend, MsgMultiSend } from 'cosmjs-types/cosmos/bank/v1beta1/tx.js'
import type { RpcAdapter, BalanceAdapter, TxData, TxMessage } from './types.js'

/** Connect to the Cosmos RPC and return a testable adapter. */
export async function createRpcAdapter(rpcUrl: string): Promise<RpcAdapter & BalanceAdapter> {
  const client = await StargateClient.connect(rpcUrl)
  return {
    getHeight: () => client.getHeight(),
    getTxsAtHeight: async (height) => {
      const txs = await client.searchTx({ height })
      return txs.map(indexedTxToTxData)
    },
    getBalance: async (address: string) => {
      const coin = await client.getBalance(address, 'uatom')
      return BigInt(coin?.amount ?? '0')
    },
  }
}

function indexedTxToTxData(tx: {
  hash: string
  code: number
  height: number
  tx: Uint8Array
}): TxData {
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
  return { hash: tx.hash, code: tx.code, height: tx.height, memo: decoded.body.memo, messages }
}
