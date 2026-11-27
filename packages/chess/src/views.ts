import { Chess } from 'chess.js'
import type { ChessState, ChessClientView, ChessColor } from './types.js'

export function getViewFor(state: ChessState, userId: string): ChessClientView {
  const myColor: ChessColor = userId === state.config.whiteUserId ? 'white' : 'black'
  const isMyTurn = state.status === 'active' && state.turn === myColor

  const chess = new Chess(state.fen)
  const legalMoves = isMyTurn ? chess.moves({ verbose: true }).map(m => m.lan) : []

  return {
    matchId: state.config.matchId,
    fen: state.fen,
    turn: state.turn,
    status: state.status,
    result: state.result,
    clocks: state.clocks,
    color: myColor,
    drawOfferedBy: state.drawOfferedBy,
    moves: state.moves,
    legalMoves,
    botMatch: Boolean(state.config.botUserId),
    inCheck: chess.inCheck(),
    resultReason: state.resultReason,
  }
}
