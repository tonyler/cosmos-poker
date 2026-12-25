import { QueryClient } from '@cosmjs/stargate'
import { connectComet } from '@cosmjs/tendermint-rpc'
import { QueryBalanceRequest, QueryBalanceResponse } from 'cosmjs-types/cosmos/bank/v1beta1/query.js'
import { QueryAllowanceRequest, QueryAllowanceResponse } from 'cosmjs-types/cosmos/feegrant/v1beta1/query.js'
import {
  BasicAllowance,
  AllowedMsgAllowance,
  PeriodicAllowance,
} from 'cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js'
import { createRpcAdapter } from './rpc.js'
import type { WalletPolicy } from './wallet.js'

type Allowance = { typeUrl: string; value: Uint8Array }
export function allowanceLimit(
  grant: Allowance | undefined,
  p: WalletPolicy,
  now: bigint,
): { ok: boolean; limit?: bigint } {
  if (grant?.typeUrl === AllowedMsgAllowance.typeUrl) {
    const restricted = AllowedMsgAllowance.decode(grant.value)
    if (!restricted.allowedMessages.includes('/cosmos.bank.v1beta1.MsgSend')) return { ok: false }
    grant = restricted.allowance
  }
  const coinAmount = (coins: { denom: string; amount: string }[]) => {
    const coin = coins.find((c) => c.denom === p.denom)
    return coin ? BigInt(coin.amount) : undefined
  }
  let basic
  let limit: bigint | undefined
  if (grant?.typeUrl === BasicAllowance.typeUrl) {
    basic = BasicAllowance.decode(grant.value)
  } else if (grant?.typeUrl === PeriodicAllowance.typeUrl) {
    const period = PeriodicAllowance.decode(grant.value)
    const active = period.periodReset.seconds <= now ? period.periodSpendLimit : period.periodCanSpend
    const periodAmt = coinAmount(active)
    if (periodAmt === undefined || periodAmt < BigInt(p.gasFee)) return { ok: false }
    limit = periodAmt
    basic = period.basic
  } else {
    return { ok: false }
  }
  if (basic.expiration && basic.expiration.seconds <= now) return { ok: false }
  if (basic.spendLimit.length > 0) {
    const basicAmt = coinAmount(basic.spendLimit)
    if (basicAmt === undefined || basicAmt < BigInt(p.gasFee)) return { ok: false }
    limit = limit === undefined || basicAmt < limit ? basicAmt : limit
  }
  return { ok: true, limit }
}

export function coversSend(
  grant: Allowance | undefined,
  p: WalletPolicy,
  now: bigint,
  requiredFee = BigInt(p.gasFee),
) {
  const info = allowanceLimit(grant, p, now)
  return info.ok && (info.limit === undefined || info.limit >= requiredFee)
}

export interface WalletRpcQueryClient {
  queryAbci(path: string, request: Uint8Array, height?: number): Promise<{ height: number; value: Uint8Array }>
}

export interface WalletRpcStatusClient {
  status(): Promise<{
    nodeInfo: { network: string }
    syncInfo: { catchingUp: boolean; latestBlockHeight: number; latestBlockTime: { getTime(): number } }
  }>
}

export interface WalletRpcOptions {
  maxAttempts?: number
  retryDelayMs?: number
}

const LAGGING_ABCI_ERROR_RE =
  /(?:height\s+\d+\s+is not available|must be less than or equal to|cannot query height|future height|invalid height)/i

const sleepMs = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

/** Compare balances with the exact indexed block, never the moving tip.
 * A missing, unsupported or exhausted operator grant stops new payments.
 * Lagging nodes behind load-balanced RPCs are retried briefly and reported
 * as transient RPC unavailability instead of tripping a hard worker pause. */
export function createWalletRpcFromClients<T extends object>(
  rpc: T,
  comet: WalletRpcStatusClient,
  abci: WalletRpcQueryClient,
  p: WalletPolicy,
  opts: WalletRpcOptions = {},
) {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3)
  const retryDelayMs = Math.max(0, opts.retryDelayMs ?? 150)

  const at = async (path: string, request: Uint8Array, height: number) => {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await abci.queryAbci(path, request, height)
        if (response.height === height) return response.value
        if (attempt < maxAttempts) {
          await sleepMs(retryDelayMs)
          continue
        }
        throw new Error(`RPC temporarily unavailable: returned height ${response.height} instead of ${height}`)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (LAGGING_ABCI_ERROR_RE.test(msg)) {
          if (attempt < maxAttempts) {
            await sleepMs(retryDelayMs)
            continue
          }
          throw new Error(`RPC temporarily unavailable: ${msg}`)
        }
        throw err
      }
    }
    throw new Error(`RPC temporarily unavailable: failed to query height ${height}`)
  }

  const getBalanceAt = async (address: string, height: number) => {
    const data = QueryBalanceRequest.encode({ address, denom: p.denom }).finish()
    const { balance } = QueryBalanceResponse.decode(await at('/cosmos.bank.v1beta1.Query/Balance', data, height))
    if (balance && balance.denom !== p.denom) throw new Error('Wrong balance denom')
    return BigInt(balance?.amount ?? '0')
  }

  const sponsorBudget = async (height: number) => {
    const minHeight = height + p.confirmations - 1
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const status = await comet.status()
      if (status.nodeInfo.network !== p.chainId || status.syncInfo.catchingUp) {
        return { ready: false, availableFee: 0n }
      }
      if (status.syncInfo.latestBlockHeight < minHeight) {
        if (attempt < maxAttempts) {
          await sleepMs(retryDelayMs)
          continue
        }
        throw new Error(
          `RPC temporarily unavailable: lagging node height ${status.syncInfo.latestBlockHeight} < ${minHeight}`,
        )
      }
      if (Math.abs(Date.now() - status.syncInfo.latestBlockTime.getTime()) > 120_000) {
        if (attempt < maxAttempts) {
          await sleepMs(retryDelayMs)
          continue
        }
        return { ready: false, availableFee: 0n }
      }
      break
    }
    const request = QueryAllowanceRequest.encode({ granter: p.sponsor, grantee: p.address }).finish()
    const { allowance } = QueryAllowanceResponse.decode(
      await at('/cosmos.feegrant.v1beta1.Query/Allowance', request, height),
    )
    if (allowance?.granter !== p.sponsor || allowance.grantee !== p.address) {
      return { ready: false, availableFee: 0n }
    }
    const info = allowanceLimit(allowance.allowance, p, BigInt(Math.floor(Date.now() / 1000)))
    if (!info.ok) return { ready: false, availableFee: 0n }
    const balance = await getBalanceAt(p.sponsor, height)
    const availableFee = info.limit !== undefined && info.limit < balance ? info.limit : balance
    return { ready: availableFee >= BigInt(p.gasFee), availableFee }
  }

  return {
    ...rpc,
    getBalanceAt,
    sponsorBudget,
    async sponsorReady(height: number) {
      return (await sponsorBudget(height)).ready
    },
  }
}

export async function createWalletRpc(url: string, p: WalletPolicy, opts?: WalletRpcOptions) {
  const rpc = await createRpcAdapter(url, p.chainId, p.denom)
  const comet = await connectComet(url)
  const abci = new QueryClient(comet)
  return createWalletRpcFromClients(rpc, comet, abci, p, opts)
}
