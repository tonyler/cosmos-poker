import type { MeResponse, SngInfo, WithdrawalRow, GameHistoryItem, LedgerEntry } from '../types.js'

const BASE = import.meta.env.VITE_API_BASE ?? ''

async function req<T>(path: string, opts: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...fetchOpts } = opts
  const headers: Record<string, string> = {}
  if (fetchOpts.body) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(`${BASE}${path}`, { ...fetchOpts, headers })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

export interface ChainConfig {
  chainId: string
  rpcUrl: string | null
  bech32Prefix: string
  denom: string
  depositAddress: string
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

  sngs: (token: string) =>
    req<SngInfo[]>('/api/sngs', { token }),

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

  ledger: (token: string) =>
    req<{ entries: LedgerEntry[]; nextCursor: string | null }>('/api/ledger', { token }),
}
