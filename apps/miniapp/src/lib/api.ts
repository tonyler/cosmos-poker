import type { MeResponse, SngInfo, WithdrawalRow, GameHistoryItem, LedgerEntry, HandHistoryResponse } from '../types.js'

const BASE = import.meta.env.VITE_API_BASE ?? ''

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message)
    this.name = 'ApiError'
  }
}

const HTTP_FRIENDLY: Record<number, string> = {
  400: 'Invalid request. Please check your input.',
  401: 'Session expired. Please sign in again.',
  403: 'You don\'t have permission to do that.',
  404: 'Not found.',
  409: 'This action conflicts with current state. Please refresh and try again.',
  422: 'Invalid input. Please check your details.',
  429: 'Too many requests. Please wait a moment and try again.',
  500: 'Something went wrong on our end. Please try again shortly.',
  502: 'Service temporarily unavailable. Please try again.',
  503: 'Service temporarily unavailable. Please try again.',
}

export async function req<T>(path: string, opts: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...fetchOpts } = opts
  const headers: Record<string, string> = {}
  if (fetchOpts.body) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, { ...fetchOpts, headers })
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
  depositAddress: string
  withdrawalFeeUatom: number
}

export const api = {
  session: (initData: string) =>
    req<{ token: string }>('/api/session', { method: 'POST', body: JSON.stringify({ initData }) }),

  config: () => req<ChainConfig>('/api/config'),

  walletChallenge: (address: string) =>
    req<{ message: string }>('/api/session/wallet/challenge', { method: 'POST', body: JSON.stringify({ address }) }),

  walletSession: (address: string, pubKey: string, signature: string) =>
    req<{ token: string }>('/api/session/wallet', { method: 'POST', body: JSON.stringify({ address, pubKey, signature }) }),

  signOut: (token: string) =>
    fetch(`${BASE}/api/session`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).then(() => undefined),

  me: (token: string) =>
    req<MeResponse>('/api/me', { token, cache: 'no-store' }),

  sngs: (token?: string | null) =>
    req<SngInfo[]>('/api/sngs', { token: token ?? undefined }),

  createSng: (token: string, buyInAtom: string, addBots = false, maxPlayers?: number) =>
    req<SngInfo>('/api/sngs', { method: 'POST', token, body: JSON.stringify({ buyInAtom, addBots, maxPlayers }) }),

  createTournament: (token: string, buyInAtom: string, startsAt: string) =>
    req<SngInfo>('/api/sngs', { method: 'POST', token, body: JSON.stringify({ buyInAtom, startsAt }) }),

  sng: (token: string, id: string) =>
    req<SngInfo>('/api/sngs/' + id, { token }),

  register: (token: string, id: string) =>
    req<unknown>(`/api/sngs/${id}/register`, { method: 'POST', token, body: '{}' }),

  unregister: (token: string, id: string) =>
    req<{ ok: boolean }>(`/api/sngs/${id}/register`, { method: 'DELETE', token }),

  cancelSng: (token: string, id: string) =>
    req<{ ok: boolean }>(`/api/sngs/${id}`, { method: 'DELETE', token }),

  withdrawals: (token: string) =>
    req<WithdrawalRow[]>('/api/withdrawals', { token }),

  createWithdrawal: (token: string, amountUatom: string, toAddress: string, idempotencyKey: string) =>
    req<WithdrawalRow>('/api/withdrawals', {
      method: 'POST',
      token,
      body: JSON.stringify({ amountUatom, toAddress, idempotencyKey }),
    }),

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

  ledger: (token: string) =>
    req<{ entries: LedgerEntry[]; nextCursor: string | null }>('/api/ledger', { token }),
}
