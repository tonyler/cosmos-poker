import { ApiError, req, fundTicket, atomicBuyIn } from './api.js'
import type { WalletTicket } from './keplr.js'
import type { ChessMatchInfo } from '../types/chess.js'

function chessAvailability(error: unknown): never {
  if (error instanceof ApiError && error.status === 404) {
    throw new ApiError('Chess is unavailable on this server. Please try again later.', 404)
  }
  throw error
}

export const chessApi = {
  listMatches: (token?: string | null) =>
    req<ChessMatchInfo[]>('/api/chess', { token: token ?? undefined, cache: 'no-store' }).catch(chessAvailability),

  results: (token: string) =>
    req<ChessMatchInfo[]>('/api/chess/results', { token, cache: 'no-store' }),

  match: (token: string, id: string) =>
    req<ChessMatchInfo>(`/api/chess/${id}`, { token, cache: 'no-store' }),

  createMatch: async (token: string, buyInAtom: string, timeControl: ChessMatchInfo['timeControl'], addBot: boolean): Promise<ChessMatchInfo> => {
    const game = await req<ChessMatchInfo & { ticket?: WalletTicket }>('/api/chess', {
      method: 'POST', token, body: JSON.stringify({ buyInAtom, timeControl, addBot }),
    }).catch(chessAvailability)
    if (!game.ticket) return game
    await fundTicket(token,game.id,game.ticket,atomicBuyIn(buyInAtom))
    return chessApi.match(token,game.id)
  },

  joinMatch: async (token: string, id: string): Promise<ChessMatchInfo> => {
    const game = await req<ChessMatchInfo & { ticket?: WalletTicket }>(`/api/chess/${id}/join`, { method: 'POST', token })
    if (!game.ticket) return game
    await fundTicket(token,id,game.ticket,BigInt(game.buyInUatom))
    return chessApi.match(token,id)
  },

  cancelMatch: (token: string, id: string) =>
    req<{ ok: boolean }>(`/api/chess/${id}`, { method: 'DELETE', token }),

  moves: (token: string, id: string) =>
    req<{ pgn: string }>(`/api/chess/${id}/moves`, { token }),
}
