import type { MeResponse, SngInfo, GameHistoryItem, HandHistoryResponse } from '../types.js'
import type { PendingWalletTicket, WalletTicket } from './keplr.js'
import { getApiBase } from './network.js'

export type { PendingWalletTicket, WalletTicket }

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message)
    this.name = 'ApiError'
  }
}

const HTTP_FRIENDLY: Record<number, string> = {
  401: 'Session expired. Please sign in again.',
  403: 'You don\'t have permission to do that.',
  409: 'This action conflicts with current state. Please refresh and try again.',
  429: 'Too many requests. Please wait a moment and try again.',
}

export async function req<T>(path: string, opts: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...fetchOpts } = opts
  const headers: Record<string, string> = {}
  if (fetchOpts.body) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  let res: Response
  try {
    res = await fetch(`${getApiBase()}${path}`, { ...fetchOpts, headers })
  } catch {
    throw new ApiError('No internet connection. Check your network and try again.', 0)
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: string; code?: string } | null
    throw new ApiError(body?.error || HTTP_FRIENDLY[res.status] || 'Something went wrong. Please try again.', res.status, body?.code)
  }
  return res.json() as Promise<T>
}

export interface ChainConfig {
  chainId: string
  rpcUrl: string | null
  bech32Prefix: string
  denom: string
  coinDenom: string
  chainName: string
  depositAddress: string
  walletEscrowEnabled?: boolean
  walletEscrowAddress?: string
  walletFeeGranter?: string
  withdrawalFeeUatom: number
}

const CONFIG_CACHE_TTL_MS = 120_000
let cachedReadyConfig: { value: ChainConfig; at: number } | null = null

export function resetConfigCache() {
  cachedReadyConfig = null
}

function sameEscrowConfig(a: ChainConfig, b: ChainConfig): boolean {
  return (
    a.chainId === b.chainId &&
    a.denom === b.denom &&
    a.bech32Prefix === b.bech32Prefix &&
    a.rpcUrl === b.rpcUrl &&
    a.walletEscrowAddress === b.walletEscrowAddress &&
    a.walletFeeGranter === b.walletFeeGranter
  )
}

async function resolveReadyConfig(opts: { configRetryMs?: number; configRetries?: number } = {}): Promise<ChainConfig> {
  const retries = opts.configRetries ?? 2
  const retryMs = opts.configRetryMs ?? 1500
  let lastConfig: ChainConfig | undefined
  let lastError: unknown

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const cfg = await api.config()
      if (cfg.walletEscrowEnabled === true) return cfg
      lastConfig = cfg
      // If we recently observed a ready config with identical escrow endpoints/chain,
      // avoid false rejection during a brief /api/config health blip.
      if (
        cachedReadyConfig &&
        Date.now() - cachedReadyConfig.at <= CONFIG_CACHE_TTL_MS &&
        sameEscrowConfig(cachedReadyConfig.value, cfg)
      ) {
        return cachedReadyConfig.value
      }
      // Only retry when escrow is configured on the server (momentary worker blip).
      if (!cfg.walletEscrowAddress || !cfg.walletFeeGranter || !cfg.rpcUrl) return cfg
    } catch (err) {
      lastError = err
      if (cachedReadyConfig && Date.now() - cachedReadyConfig.at <= CONFIG_CACHE_TTL_MS) {
        return cachedReadyConfig.value
      }
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }
  if (lastConfig) return lastConfig
  throw lastError
}

export const api = {
  session: (initData: string) =>
    req<{ token: string }>('/api/session', { method: 'POST', body: JSON.stringify({ initData }) }),

  config: async () => {
    const cfg = await req<ChainConfig>('/api/config', { cache: 'no-store' })
    if (cfg.walletEscrowEnabled === true && cfg.rpcUrl && cfg.walletEscrowAddress && cfg.walletFeeGranter) {
      cachedReadyConfig = { value: cfg, at: Date.now() }
    }
    return cfg
  },

  pendingWalletTicket: async (token: string): Promise<PendingWalletTicket | null> => {
    const res = await req<{ pending: PendingWalletTicket | null }>('/api/wallet/pending', { token, cache: 'no-store' })
    return res.pending ?? null
  },

  cancelWalletTicket: (token: string, memo: string) =>
    req<{ ok: boolean }>('/api/wallet/' + encodeURIComponent(memo), { method: 'DELETE', token, keepalive: true }),

  walletChallenge: (address: string) =>
    req<{ message: string }>('/api/session/wallet/challenge', { method: 'POST', body: JSON.stringify({ address }) }),

  walletSession: (address: string, pubKey: string, signature: string) =>
    req<{ token: string }>('/api/session/wallet', { method: 'POST', body: JSON.stringify({ address, pubKey, signature }) }),

  signOut: (token: string) =>
    fetch(`${getApiBase()}/api/session`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).then(() => undefined),

  me: (token: string) =>
    req<MeResponse>('/api/me', { token, cache: 'no-store' }),

  sngs: (token?: string | null) =>
    req<SngInfo[]>('/api/sngs', { token: token ?? undefined }),

  createSng: async (token: string, buyInAtom: string, addBots = false, maxPlayers?: number): Promise<SngInfo> => {
    const game = await req<SngInfo & { ticket?: WalletTicket }>('/api/sngs',
      { method: 'POST', token, body: JSON.stringify({ buyInAtom, addBots, maxPlayers }) })
    if (!game.ticket) return game
    await fundTicket(token,game.id,game.ticket,atomicBuyIn(buyInAtom))
    return api.sng(token,game.id)
  },

  sng: (token: string, id: string) =>
    req<SngInfo>('/api/sngs/' + id, { token }),

  register: async (token: string, id: string): Promise<{ started?: boolean }> => {
    const res = await req<{ started?: boolean; ticket?: WalletTicket }>(`/api/sngs/${id}/register`,
      { method: 'POST', token, body: '{}' })
    if (!res.ticket) return res
    const game = await api.sng(token,id)
    await fundTicket(token,id,res.ticket,BigInt(game.buyIn))
    return { started: (await api.sng(token,id)).status === 'running' }
  },

  unregister: (token: string, id: string) =>
    req<{ ok: boolean }>(`/api/sngs/${id}/register`, { method: 'DELETE', token }),

  cancelSng: (token: string, id: string) =>
    req<{ ok: boolean }>(`/api/sngs/${id}`, { method: 'DELETE', token }),

  updateProfile: (token: string, opts: { displayName?: string | null; customPhoto?: string | null }) =>
    req<{ displayName: string | null; customPhoto: string | null }>('/api/me', {
      method: 'PATCH',
      token,
      body: JSON.stringify(opts),
    }),

  gameHistory: (token: string) =>
    req<GameHistoryItem[]>('/api/game-history', { token }),

  handHistory: (token: string, id: string) =>
    req<HandHistoryResponse>(`/api/sngs/${id}/hand-history`, { token }),

}

export function atomicBuyIn(value: string) {
  if (!/^\d+(?:\.\d{1,6})?$/.test(value)) throw new Error('Invalid buy-in')
  const [whole, fraction=''] = value.split('.')
  return BigInt(whole)*1000000n + BigInt(fraction.padEnd(6,'0'))
}

export async function fundTicket(
  token: string,
  id: string,
  ticket: WalletTicket,
  amount: bigint,
  opts: { grantPollMs?: number; grantPollTries?: number; configRetryMs?: number; configRetries?: number; connectTimeoutMs?: number } = {},
) {
  const path = '/api/wallet/' + encodeURIComponent(ticket.memo)
  const releasePending = () => api.cancelWalletTicket(token, ticket.memo).catch(() => {})
  // Wait for the isolated sponsor worker to confirm the player's short-lived x/feegrant
  // before opening Keplr so the user never signs a tx that would fail fee sponsorship.
  if (ticket.feegrantStatus && ticket.feegrantStatus !== 'active') {
    if (ticket.feegrantStatus === 'failed' || ticket.feegrantStatus === 'expired') {
      await releasePending()
      throw new Error('Sponsored gas grant unavailable. Please try again.')
    }
    const pollMs = opts.grantPollMs ?? 1500
    const pollTries = opts.grantPollTries ?? 30
    let grantReady = false
    for (let i = 0; i < pollTries; i++) {
      const state = await req<{
        status: string
        id: string
        feegrantStatus?: string | null
        feegrantError?: string | null
      }>(path, { token, cache: 'no-store' }).catch(() => null)
      if (state && state.id !== id) throw new Error('Unexpected game. Do not send again.')
      if (state?.status && state.status !== 'pending') {
        await releasePending()
        throw new Error('Ticket is no longer pending. Please try again.')
      }
      if (state?.feegrantStatus === 'active') {
        grantReady = true
        break
      }
      if (state?.feegrantStatus === 'failed' || state?.feegrantStatus === 'expired') {
        await releasePending()
        throw new Error(state.feegrantError || 'Sponsored gas grant unavailable. Please try again.')
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
    if (!grantReady) {
      await releasePending()
      throw new Error('Sponsored gas approval timed out. Please try again.')
    }
  }
  let signed = false
  try {
    const { sponsoredBuyIn } = await import('./keplr.js')
    const cfg = await resolveReadyConfig(opts)
    await sponsoredBuyIn(cfg, ticket, amount, () => { signed = true }, { connectTimeoutMs: opts.connectTimeoutMs })
  } catch (e) {
    if (!signed) {
      await releasePending()
      throw e
    }
    // A broadcast error after signing is ambiguous. Check the original memo only.
  }
  for (let i=0; i<45; i++) {
    const state = await req<{ status: string; id: string }>(path,{ token,cache:'no-store' }).catch(() => null)
    if (state && state.id !== id) throw new Error('Unexpected game. Do not send again.')
    if (state?.status === 'held' || state?.status === 'settled') return
    if (state?.status === 'expired' || state?.status === 'refunded') {
      throw new Error('Seat unavailable. Matching payments will be returned to your wallet.')
    }
    await new Promise(resolve => setTimeout(resolve,2000))
  }
  throw new Error('Confirmation pending. Check your games before retrying. Do not send again.')
}
