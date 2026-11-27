import { Chess } from 'chess.js'
import type { ChessState, ChessResult } from './types.js'

/** Extract the active colour from a FEN string ('w' → white, 'b' → black). */
function fenTurn(fen: string): 'white' | 'black' {
  return fen.split(' ')[1] === 'w' ? 'white' : 'black'
}

/**
 * Subtract elapsed time from the active player's clock.
 * Does NOT set result — call checkFlag for that.
 * Returns the same reference when no time has elapsed (fast path).
 */
export function decrementClock(state: ChessState, now: number): ChessState {
  if (state.status !== 'active' || state.lastMoveAt === null) return state
  const elapsed = now - state.lastMoveAt
  if (elapsed <= 0) return state

  const active = fenTurn(state.fen)
  const before = state.clocks[active]
  const after = Math.max(0, before - elapsed)
  if (after === before) return state

  return {
    ...state,
    lastMoveAt: now,
    clocks: { ...state.clocks, [active]: after },
  }
}

/**
 * Decrement clocks then check if the active player has flagged.
 * Returns the same reference when nothing changed.
 */
export function checkFlag(state: ChessState, now: number): ChessState {
  const dec = decrementClock(state, now)
  if (dec.status !== 'active') return dec

  const active = fenTurn(dec.fen)
  if (dec.clocks[active] > 0) return dec

  // Flag: active player ran out of time — opponent wins
  const opponent = active === 'white' ? 'black' : 'white'
  const board = new Chess(dec.fen)
  const hasMatingMaterial = board.board().flat().some(piece =>
    piece && piece.color === opponent[0] && piece.type !== 'k',
  )
  const result: ChessResult = hasMatingMaterial && !board.isInsufficientMaterial() ? opponent : 'draw'
  return {
    ...dec,
    status: 'timeout',
    resultReason: result === 'draw' ? 'timeout_insufficient_material' : 'timeout',
    drawOfferedBy: null,
    result,
  }
}
