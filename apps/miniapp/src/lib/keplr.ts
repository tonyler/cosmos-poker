import { api } from './api.js'
import type { ChainConfig } from './api.js'

const COSMOS_HUB_CHAIN_ID = 'cosmoshub-4'
const ATOM_DENOM = 'uatom'
// Cosmos Hub's average gas price from the Cosmos Chain Registry.
const DEPOSIT_GAS_PRICE = '0.025uatom'

/** Keplr, on the web app (outside Telegram). A Telegram account never needs
 * it: it plays from a stored balance and withdraws to any address. */

interface KeplrKey { bech32Address: string }
interface KeplrSignature { pub_key: { type: string; value: string }; signature: string }
export interface Keplr {
  enable(chainId: string): Promise<void>
  getKey(chainId: string): Promise<KeplrKey>
  signArbitrary(chainId: string, signer: string, data: string): Promise<KeplrSignature>
  getOfflineSignerAuto(chainId: string): Promise<unknown>
}

export const keplr = (): Keplr | undefined => (window as unknown as { keplr?: Keplr }).keplr

function requireMainnet(config: ChainConfig) {
  if (config.chainId !== COSMOS_HUB_CHAIN_ID || config.bech32Prefix !== 'cosmos' || config.denom !== ATOM_DENOM) {
    throw new Error('MEOW requires Cosmos Hub mainnet')
  }
}

/** Where the web app keeps its session between visits (Telegram doesn't need it). */
// ponytail: token in localStorage is XSS-exfiltrable; httpOnly cookies need API refactor
const SESSION_KEY = 'atom-poker:session'
export const savedSession = {
  get: (): string | null => { try { return localStorage.getItem(SESSION_KEY) } catch { return null } },
  set: (token: string) => { try { localStorage.setItem(SESSION_KEY, token) } catch { /* private mode: this visit only */ } },
  clear: () => { try { localStorage.removeItem(SESSION_KEY) } catch { /* nothing saved */ } },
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

/** Deposit from the connected wallet: a transfer to the platform's deposit
 * address with the account's memo. Returns the transaction hash; the balance
 * updates once the chain watcher sees it. */
export async function depositWithKeplr(config: ChainConfig, from: string, amountUatom: bigint, memo: string): Promise<string> {
  requireMainnet(config)
  const wallet = keplr()
  if (!wallet) throw new Error('Keplr is not installed')
  if (!config.rpcUrl) throw new Error('Deposits are not available')
  await wallet.enable(config.chainId)
  const { GasPrice, SigningStargateClient, assertIsDeliverTxSuccess } = await import('@cosmjs/stargate')
  const signer = await wallet.getOfflineSignerAuto(config.chainId)
  const client = await SigningStargateClient.connectWithSigner(
    config.rpcUrl,
    signer as Parameters<typeof SigningStargateClient.connectWithSigner>[1],
    { gasPrice: GasPrice.fromString(DEPOSIT_GAS_PRICE) },
  )
  try {
    if (await client.getChainId() !== COSMOS_HUB_CHAIN_ID) throw new Error('Deposit RPC must point to Cosmos Hub mainnet')
    const result = await client.sendTokens(from, config.depositAddress, [{ denom: ATOM_DENOM, amount: amountUatom.toString() }], 'auto', memo)
    assertIsDeliverTxSuccess(result)
    return result.transactionHash
  } finally {
    client.disconnect()
  }
}
