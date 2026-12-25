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
  getOfflineSignerAuto(chainId: string, signOptions?: KeplrSignOptions): Promise<unknown>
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

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v,i) => v === b[i])

/** Never submit modified fees, edited memos or a wallet switch. Only direct
 * signing can preserve the fee-grant document byte-for-byte. */
export async function sponsoredBuyIn(config: ChainConfig, t: WalletTicket, expected: bigint, onSigned: () => void) {
  requireMainnet(config)
  const wallet = keplr()
  if (!wallet || !config.rpcUrl) throw new Error('Keplr is required for paid games')
  await wallet.enable(config.chainId)
  validateWalletTicket(config,t,expected,(await wallet.getKey(config.chainId)).bech32Address)
  const { SigningStargateClient, assertIsDeliverTxSuccess } = await import('@cosmjs/stargate')
  type Direct = Extract<Parameters<typeof SigningStargateClient.connectWithSigner>[1], { signDirect: unknown }>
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
  let client: Awaited<ReturnType<typeof SigningStargateClient.connectWithSigner>> | undefined
  try {
    const signer = await wallet.getOfflineSignerAuto(config.chainId, {
      preferNoSetFee: true,
      preferNoSetMemo: true,
    }) as Direct
    if (typeof signer.signDirect !== 'function') throw new Error('Direct wallet signing required')
    const guarded: Direct = {
      getAccounts: () => signer.getAccounts(),
      async signDirect(address, doc) {
        const body = Uint8Array.from(doc.bodyBytes), auth = Uint8Array.from(doc.authInfoBytes)
        const result = await signer.signDirect(address, doc)
        if (address !== t.sender || doc.chainId !== t.chainId || result.signed.chainId !== t.chainId ||
            !sameBytes(auth,result.signed.authInfoBytes) || !sameBytes(body,result.signed.bodyBytes) ||
            Date.parse(t.expiresAt) <= Date.now()) throw new Error('Wallet changed the sponsored transfer or ticket expired')
        onSigned()
        return result
      },
    }
    client = await SigningStargateClient.connectWithSigner(config.rpcUrl, guarded)
    if (await client.getChainId() !== COSMOS_HUB_CHAIN_ID) throw new Error('Wrong chain')
    const result = await client.sendTokens(t.sender,t.depositAddress,[{denom:t.denom,amount:t.amountUatom}],
      { gas:t.gas, amount:[{denom:t.denom,amount:t.gasFee}], granter:t.sponsor },t.memo)
    assertIsDeliverTxSuccess(result)
  } finally {
    if (hadDefaultOptions) wallet.defaultOptions = prevDefaultOptions
    else delete wallet.defaultOptions
    client?.disconnect()
  }
}
