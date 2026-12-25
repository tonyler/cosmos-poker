import { api } from './api.js'
import type { ChainConfig } from './api.js'

const COSMOS_HUB_CHAIN_ID = 'cosmoshub-4'
const COSMOS_BECH32_PREFIX = 'cosmos'
const ATOM_DENOM = 'uatom'

/** Keplr, on the web app. Paid games use sponsored direct transfers to the
 * dedicated Cosmos Hub escrow wallet. */

interface KeplrKey { bech32Address: string }
interface KeplrSignature { pub_key: { type: string; value: string }; signature: string }
export interface KeplrSignOptions {
  preferNoSetFee?: boolean
  preferNoSetMemo?: boolean
  [key: string]: unknown
}
export interface Keplr {
  enable(chainId: string): Promise<void>
  getKey(chainId: string): Promise<KeplrKey>
  signArbitrary(chainId: string, signer: string, data: string): Promise<KeplrSignature>
  getOfflineSignerAuto?(chainId: string, signOptions?: KeplrSignOptions): Promise<unknown>
  getOfflineSigner?(chainId: string, signOptions?: KeplrSignOptions): unknown
  defaultOptions?: {
    sign?: KeplrSignOptions
    [key: string]: unknown
  }
}

export const keplr = (): Keplr | undefined => (window as unknown as { keplr?: Keplr }).keplr

export function requireMainnet(config: ChainConfig) {
  if (
    config.chainId !== COSMOS_HUB_CHAIN_ID ||
    config.denom !== ATOM_DENOM ||
    (config.bech32Prefix !== undefined && config.bech32Prefix !== COSMOS_BECH32_PREFIX)
  ) {
    throw new Error('MEOW requires Cosmos Hub mainnet')
  }
}

/** Where the web app keeps its session between visits (Telegram doesn't need it). */
// The name keeps existing sign-ins from before the single-network app.
const sessionKey = () => 'meow:session:mainnet'
export const savedSession = {
  get: (): string | null => { try { return localStorage.getItem(sessionKey()) } catch { return null } },
  set: (token: string) => { try { localStorage.setItem(sessionKey(), token) } catch { /* private mode: this visit only */ } },
  clear: () => { try { localStorage.removeItem(sessionKey()) } catch { /* nothing saved */ } },
}

/** Connect Keplr and sign in: the wallet signs a one-time message (no
 * transaction, no fee). Returns a session token. */
export async function signInWithKeplr(config: ChainConfig): Promise<string> {
  requireMainnet(config)
  const wallet = keplr()
  if (!wallet) throw new Error('Keplr is not installed')
  await wallet.enable(config.chainId)
  const { bech32Address: address } = await wallet.getKey(config.chainId)
  const { message } = await api.walletChallenge(address)
  const signed = await wallet.signArbitrary(config.chainId, address, message)
  const { token } = await api.walletSession(address, signed.pub_key.value, signed.signature)
  savedSession.set(token)
  return token
}

export interface WalletTicket {
  memo: string
  sender: string
  depositAddress: string
  amountUatom: string
  expiresAt: string
  chainId: string
  denom: string
  sponsor: string
  gas: string
  gasFee: string
  feegrantStatus?: 'pending' | 'active' | 'failed' | 'expired'
  feegrantError?: string | null
}

export interface PendingWalletTicket extends WalletTicket {
  feegrantStatus: 'pending' | 'active' | 'failed' | 'expired'
  feegrantError: string | null
  gameType: string
  gameId: string
}

export function validateWalletTicket(config: ChainConfig, t: WalletTicket, expected: bigint, address: string) {
  requireMainnet(config)
  if (config.walletEscrowEnabled !== true || !config.rpcUrl || !t.sender || !t.sponsor || !t.depositAddress ||
      t.sender !== address || t.chainId !== COSMOS_HUB_CHAIN_ID || t.denom !== ATOM_DENOM ||
      t.depositAddress !== config.walletEscrowAddress || t.sponsor !== config.walletFeeGranter ||
      new Set([t.sender,t.depositAddress,t.sponsor]).size !== 3 ||
      expected <= 0n || t.amountUatom !== String(expected) || !/^M[0-9a-f]{32}$/.test(t.memo) ||
      !/^[1-9][0-9]*$/.test(t.gasFee) || !/^[1-9][0-9]*$/.test(t.gas) ||
      !(Date.parse(t.expiresAt) > Date.now())) throw new Error('Invalid or expired sponsored buy-in')
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (Array.isArray(value)) return Uint8Array.from(value as number[])
  return null
}

const sameBytes = (a: Uint8Array, b: unknown) => {
  const bytes = toBytes(b)
  return bytes !== null && a.length === bytes.length && a.every((v, i) => v === bytes[i])
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new Error(message))
    }, ms)
  })
  const tracked = promise.then(
    (value) => {
      if (timedOut) onLateResolve?.(value)
      return value
    },
    (err) => {
      if (timedOut) return undefined as unknown as T
      throw err
    },
  )
  return Promise.race([tracked, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/** Never submit modified fees, edited memos or a wallet switch. Only direct
 * signing can preserve the fee-grant document byte-for-byte. */
export async function sponsoredBuyIn(
  config: ChainConfig,
  t: WalletTicket,
  expected: bigint,
  onSigned: () => void,
  opts: { connectTimeoutMs?: number } = {},
) {
  requireMainnet(config)
  const wallet = keplr()
  if (!wallet || !config.rpcUrl) throw new Error('Keplr is required for paid games')
  await wallet.enable(config.chainId)
  validateWalletTicket(config,t,expected,(await wallet.getKey(config.chainId)).bech32Address)
  const { SigningStargateClient, assertIsDeliverTxSuccess } = await import('@cosmjs/stargate')
  type Direct = Extract<Parameters<typeof SigningStargateClient.connectWithSigner>[1], { signDirect: unknown }>
  const signOptions: KeplrSignOptions = { preferNoSetFee: true, preferNoSetMemo: true }

  // Mobile WebView wallet proxies sometimes expose non-writable/frozen defaultOptions.
  let restoreDefaultOptions: (() => void) | undefined
  try {
    const prevDefaultOptions = wallet.defaultOptions
    const hadDefaultOptions = Object.prototype.hasOwnProperty.call(wallet, 'defaultOptions')
    wallet.defaultOptions = {
      ...prevDefaultOptions,
      sign: {
        ...prevDefaultOptions?.sign,
        preferNoSetFee: true,
        preferNoSetMemo: true,
      },
    }
    restoreDefaultOptions = () => {
      if (hadDefaultOptions) wallet.defaultOptions = prevDefaultOptions
      else delete wallet.defaultOptions
    }
  } catch {
    try {
      const current = wallet.defaultOptions
      if (current && typeof current === 'object') {
        const prevSign = current.sign
        const hadSign = Object.prototype.hasOwnProperty.call(current, 'sign')
        current.sign = { ...prevSign, preferNoSetFee: true, preferNoSetMemo: true }
        restoreDefaultOptions = () => {
          if (hadSign) current.sign = prevSign
          else delete current.sign
        }
      }
    } catch {
      // Frozen proxy: signOptions passed to getOfflineSignerAuto/getOfflineSigner still apply.
    }
  }

  let client: Awaited<ReturnType<typeof SigningStargateClient.connectWithSigner>> | undefined
  try {
    let signer: Direct | undefined
    if (typeof wallet.getOfflineSignerAuto === 'function') {
      try {
        const candidate = await wallet.getOfflineSignerAuto(config.chainId, signOptions) as Direct | undefined
        if (candidate && typeof candidate.signDirect === 'function') signer = candidate
      } catch {
        // Fall back to getOfflineSigner below when available.
      }
    }
    if (!signer && typeof wallet.getOfflineSigner === 'function') {
      const candidate = await Promise.resolve(wallet.getOfflineSigner(config.chainId, signOptions)) as Direct | undefined
      if (candidate && typeof candidate.signDirect === 'function') signer = candidate
    }
    if (!signer || typeof signer.signDirect !== 'function') throw new Error('Direct wallet signing required')
    const guarded: Direct = {
      getAccounts: () => signer.getAccounts(),
      async signDirect(address, doc) {
        const body = Uint8Array.from(doc.bodyBytes), auth = Uint8Array.from(doc.authInfoBytes)
        const normalizedDoc = { ...doc, bodyBytes: Uint8Array.from(body), authInfoBytes: Uint8Array.from(auth) }
        const result = await signer.signDirect(address, normalizedDoc)
        const signedBody = toBytes(result?.signed?.bodyBytes)
        const signedAuth = toBytes(result?.signed?.authInfoBytes)
        if (address !== t.sender || doc.chainId !== t.chainId || result?.signed?.chainId !== t.chainId ||
            !signedAuth || !signedBody || !sameBytes(auth, signedAuth) || !sameBytes(body, signedBody) ||
            Date.parse(t.expiresAt) <= Date.now()) {
          throw new Error('Wallet changed the sponsored transfer or ticket expired')
        }
        onSigned()
        if (result.signed.bodyBytes !== signedBody || result.signed.authInfoBytes !== signedAuth) {
          return {
            ...result,
            signed: { ...result.signed, bodyBytes: signedBody, authInfoBytes: signedAuth },
          }
        }
        return result
      },
    }
    const connectTimeoutMs = opts.connectTimeoutMs ?? 20_000
    client = await withTimeout(
      SigningStargateClient.connectWithSigner(config.rpcUrl, guarded),
      connectTimeoutMs,
      'RPC connection timed out. Please try again.',
      (lateClient) => { lateClient.disconnect() },
    )
    const chainId = await withTimeout(
      client.getChainId(),
      connectTimeoutMs,
      'RPC chain check timed out. Please try again.',
    )
    if (chainId !== COSMOS_HUB_CHAIN_ID) throw new Error('Wrong chain')
    const result = await client.sendTokens(t.sender,t.depositAddress,[{denom:t.denom,amount:t.amountUatom}],
      { gas:t.gas, amount:[{denom:t.denom,amount:t.gasFee}], granter:t.sponsor },t.memo)
    assertIsDeliverTxSuccess(result)
  } finally {
    try {
      restoreDefaultOptions?.()
    } catch {
      // Ignore read-only/non-configurable proxy cleanup errors.
    }
    client?.disconnect()
  }
}
