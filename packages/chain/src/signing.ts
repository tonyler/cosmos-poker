import { sha256 } from '@cosmjs/crypto'
import { toHex } from '@cosmjs/encoding'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { QueryClient, SigningStargateClient, accountFromAny } from '@cosmjs/stargate'
import { connectComet } from '@cosmjs/tendermint-rpc'
import { QueryAccountRequest, QueryAccountResponse } from 'cosmjs-types/cosmos/auth/v1beta1/query.js'
import { TxRaw } from 'cosmjs-types/cosmos/tx/v1beta1/tx.js'
import { ATOM_DENOM, COSMOS_ADDRESS_PREFIX, COSMOS_HUB_CHAIN_ID, connectCosmosHub } from './network.js'

export interface SignerData {
  accountNumber: number
  sequence: number
  chainId: string
  /** The chain height when this was read. */
  height: number
}

/**
 * Signing adapter injected into the withdrawal worker.
 * Production: createCosmosSigningAdapter(); Tests: mock.
 */
export interface SigningAdapter {
  /** The hot-wallet address funds are sent FROM. */
  readonly fromAddress: string
  /** Fetch current account info and chain height atomically. Call fresh for every withdrawal. */
  getAccountInfo(minHeight?: number): Promise<SignerData>
  /**
   * Sign the withdrawal tx and return raw bytes (does NOT broadcast). The tx
   * is invalid in any block after `timeoutHeight`.
   */
  buildTxBytes(
    to: string,
    amountUatom: bigint,
    feeUatom: bigint,
    signerData: SignerData,
    timeoutHeight: bigint,
  ): Promise<Uint8Array>
  /**
   * Broadcast to mempool only (broadcast_tx_sync).
   * Throws on network error or mempool rejection.
   * A throw after the tx may or may not have landed: treat as ambiguous.
   */
  broadcastSync(txBytes: Uint8Array): Promise<void>
  /** Look up a confirmed tx by hash. Returns null if not yet included. */
  getTx(hash: string): Promise<{ code: number; height?: number } | null>
  /**
   * The hot wallet's account sequence in the state committed at exactly this
   * height. Throws if the node can't answer for that height.
   */
  getSequenceAt(height: number): Promise<number>
}

/** Compute the Tendermint tx hash from signed tx bytes (deterministic). */
export function txHashFromBytes(txBytes: Uint8Array): string {
  return toHex(sha256(txBytes)).toUpperCase()
}

export class BroadcastRejectedError extends Error {}

/** Production signing adapter backed by CosmJS + JSON-RPC. */
export async function createCosmosSigningAdapter(
  rpcUrl: string,
  mnemonic: string,
  opts: { gasLimit?: number; chainId?: string; bech32Prefix?: string; denom?: string; feeGranter?: string } = {},
): Promise<SigningAdapter> {
  const { chainId = COSMOS_HUB_CHAIN_ID, bech32Prefix = COSMOS_ADDRESS_PREFIX, denom = ATOM_DENOM } = opts
  const gasLimit = String(opts.gasLimit ?? 200_000)
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: bech32Prefix })
  const [account] = await wallet.getAccounts()
  const fromAddress = account.address

  const queryClient = await connectCosmosHub(rpcUrl, chainId)
  const signingClient = await SigningStargateClient.connectWithSigner(rpcUrl, wallet)
  const abci = new QueryClient(await connectComet(rpcUrl))

  return {
    fromAddress,

    async getAccountInfo(minHeight?: number) {
      // Query account + committed height atomically from the same ABCI response so a
      // load-balanced RPC cannot mix an older node's sequence with a newer node's height.
      const request = QueryAccountRequest.encode({ address: fromAddress }).finish()
      const res = await abci.queryAbci('/cosmos.auth.v1beta1.Query/Account', request)
      if (minHeight !== undefined && res.height < minHeight) {
        throw new Error(`RPC temporarily unavailable: account height ${res.height} behind ${minHeight}`)
      }
      const { account } = QueryAccountResponse.decode(res.value)
      if (!account) throw new Error(`Account ${fromAddress} not found on chain`)
      const acc = accountFromAny(account)
      return { accountNumber: acc.accountNumber, sequence: acc.sequence, chainId, height: res.height }
    },

    async buildTxBytes(to, amountUatom, feeUatom, signerData, timeoutHeight) {
      const msg = {
        typeUrl: '/cosmos.bank.v1beta1.MsgSend',
        value: {
          fromAddress,
          toAddress: to,
          amount: [{ denom, amount: String(amountUatom) }],
        },
      }
      const fee = {
        amount: [{ denom, amount: String(feeUatom) }],
        gas: gasLimit,
        granter: opts.feeGranter,
      }
      const { accountNumber, sequence } = signerData
      const txRaw = await signingClient.sign(fromAddress, [msg], fee, '', { accountNumber, sequence, chainId }, timeoutHeight)
      return TxRaw.encode(txRaw).finish()
    },

    async broadcastSync(txBytes) {
      // Use broadcast_tx_sync via raw JSON-RPC so we get the hash back immediately
      // without waiting for block inclusion.
      const b64 = Buffer.from(txBytes).toString('base64')
      const res = await fetch(rpcUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'broadcast_tx_sync',
          params: { tx: b64 },
        }),
      })
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}: ${await res.text()}`)
      const json = (await res.json()) as {
        result?: { code?: number; log?: string; hash?: string }
        error?: unknown
      }
      if (json.error) throw new Error(`RPC error: ${JSON.stringify(json.error)}`)
      if (json.result?.hash?.toUpperCase() !== txHashFromBytes(txBytes)) throw new Error('RPC returned an invalid broadcast hash')
      if ((json.result.code ?? 0) !== 0) {
        throw new BroadcastRejectedError(`Mempool rejected (code ${json.result.code}): ${json.result.log ?? ''}`)
      }
    },

    async getTx(hash) {
      const tx = await queryClient.getTx(hash)
      if (!tx) return null
      if (tx.hash !== hash.toUpperCase() || txHashFromBytes(tx.tx) !== tx.hash) throw new Error('RPC transaction mismatch')
      return { code: tx.code, height: tx.height }
    },

    async getSequenceAt(height) {
      const request = QueryAccountRequest.encode({ address: fromAddress }).finish()
      const res = await abci.queryAbci('/cosmos.auth.v1beta1.Query/Account', request, height)
      // A load-balanced RPC may answer from another height: never trust that.
      if (res.height !== height) throw new Error(`Asked for height ${height}, got ${res.height}`)
      const { account } = QueryAccountResponse.decode(res.value)
      if (!account) throw new Error(`Account ${fromAddress} not found at height ${height}`)
      return accountFromAny(account).sequence
    },
  }
}
