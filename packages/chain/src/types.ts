// ─── Shared interfaces used across the chain package ─────────────────────────

export interface Coin {
  denom: string
  amount: string
}

export interface TxMessage {
  typeUrl: string
  // MsgSend
  fromAddress?: string
  toAddress?: string
  amount?: Coin[]
  // MsgMultiSend
  inputs?: { address: string; coins: Coin[] }[]
  outputs?: { address: string; coins: Coin[] }[]
}

/** Normalised tx representation — produced by src/rpc.ts, consumed by decoder/watcher. */
export interface TxData {
  hash: string
  code: number
  height: number
  memo: string
  messages: TxMessage[]
  /** The tx's `transfer` events: what the chain says actually moved, whatever the message type. */
  transfers?: Transfer[]
}

export interface Transfer {
  sender: string
  recipient: string
  /** Coins as the chain writes them, e.g. "1000uatom,5ibc/27…". */
  amount: string
}

/** A single uatom credit destined for our deposit address. */
export interface Deposit {
  txhash: string
  msgIndex: number
  /** For MsgSend always 0; for MsgMultiSend = index of the matching output. */
  subIndex: number
  fromAddress: string
  amount: bigint
  memo: string
}

/** Minimal structured logger interface (pino-compatible). */
export interface Logger {
  info(obj: object | string, msg?: string): void
  warn(obj: object | string, msg?: string): void
  error(obj: object | string, msg?: string): void
}

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}

/** RPC adapter — injected into the watcher, mocked in tests. */
export interface RpcAdapter {
  getHeight(): Promise<number>
  /** All indexed transfers to an address within (afterHeight, throughHeight]. */
  getIncomingTxs(afterHeight: number, throughHeight: number, recipient: string): Promise<TxData[]>
}

/** Minimal on-chain balance query — separate from RpcAdapter so deposit watcher mocks stay simple. */
export interface BalanceAdapter {
  getBalance(address: string): Promise<bigint>
}

/** Withdrawal row as returned by Postgres. */
export type WithdrawalStatus =
  | 'requested'
  | 'signing'
  | 'broadcast'
  | 'confirmed'
  | 'failed'
  | 'needs_review'

export interface WithdrawalRow {
  id: string
  user_id: string
  amount_uatom: bigint
  fee_uatom: bigint
  net_uatom: bigint
  to_address: string
  status: WithdrawalStatus
  txhash: string | null
  sequence: bigint | null
  /** The last block its tx can be included in (null for rows signed before expiry existed). */
  timeout_height: bigint | null
  failure_reason: string | null
  idempotency_key: string
  created_at: Date
  updated_at: Date
}

/** Redis-style lock injected into the watcher. */
export interface Lock {
  acquire(): Promise<boolean>
  renew(): Promise<void>
  release(): Promise<void>
}

export const noOpLock: Lock = {
  acquire: async () => true,
  renew: async () => {},
  release: async () => {},
}

export interface WatcherConfig {
  depositAddress: string
  pollIntervalMs: number
  denom?: string
}
