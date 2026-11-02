import type { MeResponse, SngInfo, WithdrawalRow, LedgerEntry, GameHistoryItem } from '../types.js'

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

export const api = {
  session: (initData: string) =>
    req<{ token: string }>('/api/session', { method: 'POST', body: JSON.stringify({ initData }) }),

  me: (token: string) =>
    req<MeResponse>('/api/me', { token }),

  sngs: (token: string) =>
    req<SngInfo[]>('/api/sngs', { token }),

  createSng: (token: string, buyInAtom: string, addBots = false, maxPlayers?: number) =>
    req<SngInfo>('/api/sngs', { method: 'POST', token, body: JSON.stringify({ buyInAtom, addBots, maxPlayers }) }),

  createTournament: (token: string, input: {
    buyInAtom: string; maxPlayers: number; scheduledStartAt: string; registrationClosesAt: string; checkinOpensAt: string; checkinClosesAt: string
    phases: { maxPlayersPerTable: number; advanceCount: number; startsAt?: string; breakAfterMs?: number }[]
  }) => req<SngInfo>('/api/sngs/tournament', { method: 'POST', token, body: JSON.stringify(input) }),

  sng: (token: string, id: string) =>
    req<SngInfo>('/api/sngs/' + id, { token }),

  register: (token: string, id: string) =>
    req<unknown>(`/api/sngs/${id}/register`, { method: 'POST', token, body: '{}' }),

  checkIn: (token: string, id: string) =>
    req<{ ok: boolean }>(`/api/sngs/${id}/checkin`, { method: 'POST', token, body: '{}' }),

  activeTournamentTable: (token: string, id: string) =>
    req<{ tableId: string }>(`/api/sngs/${id}/play`, { token }),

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

  ledger: (token: string, cursor?: string) =>
    req<LedgerEntry[]>('/api/ledger' + (cursor ? `?cursor=${cursor}` : ''), { token }),

  gameHistory: (token: string) =>
    req<GameHistoryItem[]>('/api/game-history', { token }),
}
