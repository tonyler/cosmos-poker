import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { QueryClient, SigningStargateClient, accountFromAny, assertIsDeliverTxSuccess } from '@cosmjs/stargate'
import { connectComet } from '@cosmjs/tendermint-rpc'
import { QueryAccountRequest, QueryAccountResponse } from 'cosmjs-types/cosmos/auth/v1beta1/query.js'
import { QueryBalanceRequest, QueryBalanceResponse } from 'cosmjs-types/cosmos/bank/v1beta1/query.js'
import { QueryAllowanceRequest, QueryAllowanceResponse } from 'cosmjs-types/cosmos/feegrant/v1beta1/query.js'
import { AllowedMsgAllowance, BasicAllowance } from 'cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js'
import { MsgGrantAllowance, MsgRevokeAllowance } from 'cosmjs-types/cosmos/feegrant/v1beta1/tx.js'
import { TxRaw } from 'cosmjs-types/cosmos/tx/v1beta1/tx.js'
import { connectCosmosHub } from './network.js'
import { validAccount, type WalletPolicy } from './wallet.js'
import { allowanceLimit, coversSend } from './wallet-rpc.js'

export const MSG_SEND_TYPE_URL = '/cosmos.bank.v1beta1.MsgSend'
export const MSG_GRANT_ALLOWANCE_TYPE_URL = '/cosmos.feegrant.v1beta1.MsgGrantAllowance'
export const MSG_REVOKE_ALLOWANCE_TYPE_URL = '/cosmos.feegrant.v1beta1.MsgRevokeAllowance'

/** Hard upper bound on player fee-grant lifetime (20 minutes). */
export const MAX_PLAYER_GRANT_TTL_SEC = 1200n

export interface FeegrantAllowance {
  typeUrl: string
  value: Uint8Array
}

export interface GrantSendParams {
  grantee: string
  /** Required and capped at policy.gasFee for player grants. May be omitted ONLY for policy.address. */
  spendLimitUatom?: bigint
  /** Required and short-lived for player grants. */
  expiresAtSec?: bigint
  /** Atomically prepend MsgRevokeAllowance when an old allowance already exists on chain. */
  replaceExisting: boolean
}

export interface FeegrantAdapter {
  readonly granterAddress: string
  getAllowance(grantee: string): Promise<FeegrantAllowance | null>
  getBalance(): Promise<bigint>
  grantSendAllowance(params: GrantSendParams): Promise<{ txHash: string }>
  revokeAllowance(grantee: string): Promise<{ txHash: string }>
}

/** Validate that a feegrant target & bounds strictly uphold escrow/sponsor isolation and anti-drain caps. */
export function validateGrantTarget(
  policy: WalletPolicy,
  params: GrantSendParams,
  nowSec = BigInt(Math.floor(Date.now() / 1000)),
): void {
  const { grantee, spendLimitUatom, expiresAtSec } = params
  if (!validAccount(grantee, policy.prefix)) {
    throw new Error('Invalid feegrant grantee address')
  }
  if (grantee === policy.sponsor) {
    throw new Error('Sponsor cannot grant allowance to itself')
  }
  const gasFee = BigInt(policy.gasFee)
  if (grantee === policy.address) {
    // Escrow wallet grant: allowed to be unlimited (funded strictly by sponsor's balance)
    // or explicitly capped >= gasFee. Never expired.
    if (spendLimitUatom !== undefined && spendLimitUatom < gasFee) {
      throw new Error('Escrow spend limit below single tx fee')
    }
    if (expiresAtSec !== undefined && expiresAtSec <= nowSec) {
      throw new Error('Escrow grant expiration must be in the future')
    }
    return
  }
  // Player grant: MUST be short-lived and capped at a single WALLET_GAS_FEE.
  if (spendLimitUatom === undefined || spendLimitUatom <= 0n || spendLimitUatom > gasFee) {
    throw new Error('Player feegrant must be capped at WALLET_GAS_FEE')
  }
  if (expiresAtSec === undefined || expiresAtSec <= nowSec || expiresAtSec > nowSec + MAX_PLAYER_GRANT_TTL_SEC) {
    throw new Error('Player feegrant must have a short future expiration')
  }
}

/** Build an AllowedMsgAllowance restricting fee usage strictly to /cosmos.bank.v1beta1.MsgSend. */
export function buildAllowedSendAllowance(
  policy: WalletPolicy,
  opts: { spendLimitUatom?: bigint; expiresAtSec?: bigint } = {},
): FeegrantAllowance {
  const basic = BasicAllowance.fromPartial({
    spendLimit:
      opts.spendLimitUatom !== undefined
        ? [{ denom: policy.denom, amount: String(opts.spendLimitUatom) }]
        : [],
    expiration:
      opts.expiresAtSec !== undefined
        ? { seconds: opts.expiresAtSec, nanos: 0 }
        : undefined,
  })
  const basicAny: FeegrantAllowance = {
    typeUrl: BasicAllowance.typeUrl,
    value: BasicAllowance.encode(basic).finish(),
  }
  const allowed = AllowedMsgAllowance.fromPartial({
    allowance: basicAny,
    allowedMessages: [MSG_SEND_TYPE_URL],
  })
  return {
    typeUrl: AllowedMsgAllowance.typeUrl,
    value: AllowedMsgAllowance.encode(allowed).finish(),
  }
}

/** Build the MsgGrantAllowance (and optional preceding MsgRevokeAllowance) messages. */
export function buildFeegrantMessages(
  policy: WalletPolicy,
  params: GrantSendParams,
  nowSec = BigInt(Math.floor(Date.now() / 1000)),
) {
  validateGrantTarget(policy, params, nowSec)
  const msgs: Array<{ typeUrl: string; value: MsgRevokeAllowance | MsgGrantAllowance }> = []
  if (params.replaceExisting) {
    msgs.push({
      typeUrl: MSG_REVOKE_ALLOWANCE_TYPE_URL,
      value: MsgRevokeAllowance.fromPartial({
        granter: policy.sponsor,
        grantee: params.grantee,
      }),
    })
  }
  msgs.push({
    typeUrl: MSG_GRANT_ALLOWANCE_TYPE_URL,
    value: MsgGrantAllowance.fromPartial({
      granter: policy.sponsor,
      grantee: params.grantee,
      allowance: buildAllowedSendAllowance(policy, {
        spendLimitUatom: params.spendLimitUatom,
        expiresAtSec: params.expiresAtSec,
      }),
    }),
  })
  return msgs
}

/** Strict check for whether an existing escrow grant is MsgSend-only and covers the reserve. */
export function isStrictEscrowSendAllowance(
  grant: FeegrantAllowance | null | undefined,
  policy: WalletPolicy,
  nowSec = BigInt(Math.floor(Date.now() / 1000)),
): boolean {
  if (!grant || grant.typeUrl !== AllowedMsgAllowance.typeUrl) return false
  const allowed = AllowedMsgAllowance.decode(grant.value)
  if (allowed.allowedMessages.length !== 1 || allowed.allowedMessages[0] !== MSG_SEND_TYPE_URL) {
    return false
  }
  const minNeeded = BigInt(policy.gasFee) * BigInt(policy.feeMinReserveTxs)
  return coversSend(grant, policy, nowSec, minNeeded)
}

/** Strict check for whether an existing player grant is MsgSend-only, capped at gasFee, and still valid. */
export function isStrictPlayerSendAllowance(
  grant: FeegrantAllowance | null | undefined,
  policy: WalletPolicy,
  nowSec: bigint,
  minValidUntilSec: bigint,
): boolean {
  if (!grant || grant.typeUrl !== AllowedMsgAllowance.typeUrl) return false
  const allowed = AllowedMsgAllowance.decode(grant.value)
  if (allowed.allowedMessages.length !== 1 || allowed.allowedMessages[0] !== MSG_SEND_TYPE_URL) {
    return false
  }
  if (!allowed.allowance || allowed.allowance.typeUrl !== BasicAllowance.typeUrl) return false
  const basic = BasicAllowance.decode(allowed.allowance.value)
  if (!basic.expiration || basic.expiration.seconds < minValidUntilSec) return false
  const gasFee = BigInt(policy.gasFee)
  const info = allowanceLimit(grant, policy, nowSec)
  return info.ok && info.limit !== undefined && info.limit >= gasFee && info.limit <= gasFee
}

/**
 * Bootstrap or maintain the AllowedMsgAllowance (/cosmos.bank.v1beta1.MsgSend)
 * from WALLET_FEE_GRANTER -> WALLET_ESCROW_ADDRESS.
 * Fail-closed when the sponsor account has not been funded yet.
 */
export async function ensureEscrowGrant(
  policy: WalletPolicy,
  adapter: FeegrantAdapter,
  nowSec = BigInt(Math.floor(Date.now() / 1000)),
): Promise<{ status: 'already_active' } | { status: 'granted'; txHash: string }> {
  if (adapter.granterAddress !== policy.sponsor) {
    throw new Error('Sponsor signer mismatch')
  }
  const existing = await adapter.getAllowance(policy.address)
  if (isStrictEscrowSendAllowance(existing, policy, nowSec)) {
    return { status: 'already_active' }
  }
  const gasFee = BigInt(policy.gasFee)
  const balance = await adapter.getBalance()
  if (balance < gasFee * 2n) {
    throw new Error('Sponsor balance too low to grant escrow allowance')
  }
  const { txHash } = await adapter.grantSendAllowance({
    grantee: policy.address,
    replaceExisting: existing !== null,
  })
  return { status: 'granted', txHash }
}

/** Read-only query for an on-chain x/feegrant allowance between granter and grantee. */
export async function queryFeegrantAllowance(
  rpcUrl: string,
  granter: string,
  grantee: string,
): Promise<FeegrantAllowance | null> {
  const comet = await connectComet(rpcUrl)
  try {
    const abci = new QueryClient(comet)
    const req = QueryAllowanceRequest.encode({ granter, grantee }).finish()
    try {
      const res = await abci.queryAbci('/cosmos.feegrant.v1beta1.Query/Allowance', req)
      const decoded = QueryAllowanceResponse.decode(res.value)
      const raw = decoded.allowance?.allowance
      if (!raw || !raw.typeUrl) return null
      return { typeUrl: raw.typeUrl, value: raw.value }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/not found|code\s*=\s*NotFound|fee-grant not found/i.test(msg)) return null
      throw err
    }
  } finally {
    comet.disconnect()
  }
}

/**
 * Production isolated x/feegrant adapter.
 * MUST ONLY be constructed inside the isolated wallet worker or one-shot setup script
 * using WALLET_SPONSOR_MNEMONIC from .env.wallet-worker.
 */
export async function createCosmosFeegrantAdapter(
  rpcUrl: string,
  sponsorMnemonic: string,
  policy: WalletPolicy,
): Promise<FeegrantAdapter> {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(sponsorMnemonic, { prefix: policy.prefix })
  const [account] = await wallet.getAccounts()
  const granterAddress = account.address
  if (granterAddress !== policy.sponsor) {
    throw new Error(`Sponsor mnemonic derives ${granterAddress}, expected WALLET_FEE_GRANTER ${policy.sponsor}`)
  }

  // Enforce exact chainId before creating the signer client.
  const verifyClient = await connectCosmosHub(rpcUrl, policy.chainId)
  verifyClient.disconnect()

  const comet = await connectComet(rpcUrl)
  const abci = new QueryClient(comet)
  const signingClient = await SigningStargateClient.connectWithSigner(rpcUrl, wallet)

  const queryAllowance = async (grantee: string): Promise<FeegrantAllowance | null> => {
    try {
      const req = QueryAllowanceRequest.encode({ granter: granterAddress, grantee }).finish()
      const res = await abci.queryAbci('/cosmos.feegrant.v1beta1.Query/Allowance', req)
      const decoded = QueryAllowanceResponse.decode(res.value)
      const raw = decoded.allowance?.allowance
      if (!raw || !raw.typeUrl) return null
      return { typeUrl: raw.typeUrl, value: raw.value }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/not found|code\s*=\s*NotFound|fee-grant not found/i.test(msg)) return null
      throw err
    }
  }

  const getBalance = async (): Promise<bigint> => {
    const req = QueryBalanceRequest.encode({ address: granterAddress, denom: policy.denom }).finish()
    const res = await abci.queryAbci('/cosmos.bank.v1beta1.Query/Balance', req)
    const { balance } = QueryBalanceResponse.decode(res.value)
    if (balance && balance.denom !== policy.denom) throw new Error('Wrong sponsor balance denom')
    return BigInt(balance?.amount ?? '0')
  }

  let lastConfirmedSeq: number | null = null
  const broadcastSponsorMsgs = async (msgs: Array<{ typeUrl: string; value: unknown }>) => {
    const req = QueryAccountRequest.encode({ address: granterAddress }).finish()
    const accRes = await abci.queryAbci('/cosmos.auth.v1beta1.Query/Account', req)
    const { account } = QueryAccountResponse.decode(accRes.value)
    if (!account) throw new Error(`Sponsor account ${granterAddress} not found on chain`)
    const acc = accountFromAny(account)
    if (lastConfirmedSeq !== null && acc.sequence <= lastConfirmedSeq) {
      throw new Error(
        `RPC temporarily unavailable: stale sponsor sequence ${acc.sequence} <= ${lastConfirmedSeq}`,
      )
    }
    const fee = {
      amount: [{ denom: policy.denom, amount: policy.gasFee }],
      gas: policy.grantGas,
    }
    const txRaw = await signingClient.sign(granterAddress, msgs, fee, '', {
      accountNumber: acc.accountNumber,
      sequence: acc.sequence,
      chainId: policy.chainId,
    })
    const res = await signingClient.broadcastTx(TxRaw.encode(txRaw).finish())
    assertIsDeliverTxSuccess(res)
    lastConfirmedSeq = acc.sequence
    return { txHash: res.transactionHash.toUpperCase() }
  }

  return {
    granterAddress,
    getAllowance: queryAllowance,
    getBalance,
    async grantSendAllowance(params) {
      const msgs = buildFeegrantMessages(policy, params)
      return broadcastSponsorMsgs(msgs)
    },
    async revokeAllowance(grantee) {
      if (!validAccount(grantee, policy.prefix) || grantee === policy.sponsor) {
        throw new Error('Invalid feegrant revoke target')
      }
      const msgs = [
        {
          typeUrl: MSG_REVOKE_ALLOWANCE_TYPE_URL,
          value: MsgRevokeAllowance.fromPartial({ granter: granterAddress, grantee }),
        },
      ]
      return broadcastSponsorMsgs(msgs)
    },
  }
}
