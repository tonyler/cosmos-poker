import { fromBech32 } from '@cosmjs/encoding'
import type { TxData } from './types.js'
import { unreadAmount } from './decoder.js'
import { z } from 'zod'

export interface WalletPolicy {
  chainId: string
  denom: string
  address: string
  sponsor: string
  prefix: string
  confirmations: number
  gas: string
  gasFee: string
  grantGas: string
  startHeight: number
  feeMinReserveTxs: number
  feeWarnTxs: number
  grantMaxPerHour: number
  grantMaxPerDay: number
  grantGlobalPerHour: number
}

export function validAccount(address: string, prefix: string) {
  try {
    const decoded = fromBech32(address)
    return address === address.toLowerCase() && decoded.prefix === prefix && decoded.data.length === 20
  } catch {
    return false
  }
}

// Do not use truthiness for configuration strings ('false' is truthy).
export function walletPolicy(
  env: Record<string, string | undefined>,
  network: {
    CHAIN_ID: string
    DENOM: string
    BECH32_PREFIX: string
    DEPOSIT_ADDRESS: string
    RPC_URL?: string
  },
): WalletPolicy | undefined {
  if (env.WALLET_ESCROW_ENABLED !== 'true') return
  const positive = z.coerce.number().int().positive().safe()
  const opts = z
    .object({
      WALLET_ESCROW_ADDRESS: z.string().min(1),
      WALLET_FEE_GRANTER: z.string().min(1),
      WALLET_CONFIRMATIONS: positive.min(2).default(3),
      WALLET_START_HEIGHT: positive,
      WALLET_GAS: positive.default(200000),
      WALLET_GAS_FEE: z.string().regex(/^[1-9][0-9]{0,17}$/),
      WALLET_GRANT_GAS: positive.default(250000),
      WALLET_FEE_MIN_TXS: positive.default(20),
      WALLET_FEE_WARN_TXS: positive.default(50),
      WALLET_GRANT_MAX_PER_HOUR: positive.default(12),
      WALLET_GRANT_MAX_PER_DAY: positive.default(40),
      WALLET_GRANT_GLOBAL_PER_HOUR: positive.default(200),
    })
    .parse(env)
  const { CHAIN_ID: chainId, DENOM: denom, BECH32_PREFIX: prefix } = network
  const address = opts.WALLET_ESCROW_ADDRESS,
    sponsor = opts.WALLET_FEE_GRANTER
  if (
    !network.RPC_URL ||
    !chainId ||
    !denom ||
    !validAccount(address, prefix) ||
    !validAccount(sponsor, prefix) ||
    new Set([address, sponsor, network.DEPOSIT_ADDRESS.toLowerCase()]).size !== 3 ||
    env.FREE_PLAY === 'true' ||
    env.LEGACY_SETTLEMENT_ENABLED === 'true' ||
    env.ESCROW_CONTRACT
  )
    throw new Error('Invalid or overlapping escrow wallets/modes')
  return {
    address,
    sponsor,
    prefix,
    chainId,
    denom,
    confirmations: opts.WALLET_CONFIRMATIONS,
    gas: String(opts.WALLET_GAS),
    gasFee: opts.WALLET_GAS_FEE,
    grantGas: String(opts.WALLET_GRANT_GAS),
    startHeight: opts.WALLET_START_HEIGHT,
    feeMinReserveTxs: opts.WALLET_FEE_MIN_TXS,
    feeWarnTxs: Math.max(opts.WALLET_FEE_WARN_TXS, opts.WALLET_FEE_MIN_TXS),
    grantMaxPerHour: opts.WALLET_GRANT_MAX_PER_HOUR,
    grantMaxPerDay: Math.max(opts.WALLET_GRANT_MAX_PER_DAY, opts.WALLET_GRANT_MAX_PER_HOUR),
    grantGlobalPerHour: opts.WALLET_GRANT_GLOBAL_PER_HOUR,
  }
}

/** Only an unambiguous single MsgSend corroborated by the transfer event can
 * fund a seat. Keep malformed, multi-message and foreign-asset txs for review. */
export function inspectReceipt(tx: TxData, policy: WalletPolicy, head: number) {
  if (
    tx.code !== 0 ||
    !Number.isSafeInteger(tx.height) ||
    tx.height < 1 ||
    !Number.isSafeInteger(head) ||
    tx.height > head - policy.confirmations + 1
  )
    return
  const events = tx.transfers?.filter((t) => t.recipient === policy.address) ?? []
  const msg = tx.messages[0],
    coin = msg?.amount?.[0]
  const amount = unreadAmount(tx, policy.address, [], policy.denom)
  const exact =
    events.length === 1 &&
    tx.messages.length === 1 &&
    msg.typeUrl === '/cosmos.bank.v1beta1.MsgSend' &&
    msg.toAddress === policy.address &&
    msg.fromAddress === events[0].sender &&
    msg.fromAddress !== policy.address &&
    msg.amount?.length === 1 &&
    coin?.denom === policy.denom &&
    coin.amount === String(amount) &&
    events[0].amount === coin.amount + policy.denom &&
    amount > 0n &&
    amount <= 9223372036854775807n
  return {
    hash: tx.hash.toUpperCase(),
    height: tx.height,
    memo: tx.memo.replaceAll('\0', '�'),
    amount,
    sender: events[0]?.sender ?? null,
    exact,
  }
}

export function receiptAction(
  receipt: NonNullable<ReturnType<typeof inspectReceipt>>,
  ticket: { sender: string; amount: string | bigint; status: string; valid: boolean } | undefined,
  canSeat: boolean,
) {
  if (!ticket || !receipt.exact || receipt.sender !== ticket.sender) return 'review'
  if (BigInt(ticket.amount) !== receipt.amount || ticket.status !== 'pending' || !ticket.valid || !canSeat)
    return 'refund'
  return 'held'
}
