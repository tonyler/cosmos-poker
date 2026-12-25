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

/** Compare balances with the exact indexed block, never the moving tip.
 * A missing, unsupported or exhausted operator grant stops new payments. */
export async function createWalletRpc(url: string, p: WalletPolicy) {
  const rpc = await createRpcAdapter(url, p.chainId, p.denom)
  const comet = await connectComet(url)
  const abci = new QueryClient(comet)
  const at = async (path: string, request: Uint8Array, height: number) => {
    const response = await abci.queryAbci(path, request, height)
    if (response.height !== height) throw new Error('RPC returned the wrong height')
    return response.value
  }
  const getBalanceAt = async (address: string, height: number) => {
    const data = QueryBalanceRequest.encode({ address, denom: p.denom }).finish()
    const { balance } = QueryBalanceResponse.decode(await at('/cosmos.bank.v1beta1.Query/Balance', data, height))
    if (balance && balance.denom !== p.denom) throw new Error('Wrong balance denom')
    return BigInt(balance?.amount ?? '0')
  }
  const sponsorBudget = async (height: number) => {
    const status = await comet.status()
    if (
      status.nodeInfo.network !== p.chainId ||
      status.syncInfo.catchingUp ||
      status.syncInfo.latestBlockHeight < height + p.confirmations - 1 ||
      Math.abs(Date.now() - status.syncInfo.latestBlockTime.getTime()) > 120_000
    ) {
      return { ready: false, availableFee: 0n }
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
