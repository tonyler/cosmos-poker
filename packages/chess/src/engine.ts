import { Chess } from 'chess.js'
import type { ChessConfig, ChessState, ChessResult, ChessStatus, MoveResult } from './types.js'
import { checkFlag } from './clock.js'

const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

export function createGame(config: ChessConfig, now: number): ChessState {
  return {
    config,
    fen: INITIAL_FEN,
    turn: 'white',
    status: 'active',
    result: null,
    clocks: {
      white: config.timeControlInitialMs,
      black: config.timeControlInitialMs,
    },
    lastMoveAt: now,
    moves: [],
    drawOfferedBy: null,
  }
}

export function applyMove(
  state: ChessState,
  uci: string,
  userId: string,
  now: number,
): MoveResult {
  if (state.status !== 'active') {
    return { ok: false, reason: 'Game is already over' }
  }

  if (state.lastMoveAt && now < state.lastMoveAt) {
    return { ok: false, reason: 'Invalid timestamp' }
  }

  // Reject move if the player's clock has already expired
  const flagChecked = checkFlag(state, now)
  if (flagChecked.status !== 'active') {
    return { ok: false, reason: 'Time expired' }
  }

  const activeUserId = state.turn === 'white'
    ? state.config.whiteUserId
    : state.config.blackUserId

  if (userId !== activeUserId) {
    return { ok: false, reason: 'Not your turn' }
  }

  const chess = state.moves.length ? replayMoves(state) : new Chess(state.fen)
  let mv: ReturnType<typeof chess.move>
  try {
    mv = chess.move(uci)
  } catch {
    return { ok: false, reason: 'Illegal move' }
  }

  // Update the moving player's clock: subtract elapsed, then add increment
  const movedColor = state.turn
  const newClocks = { ...flagChecked.clocks }
  newClocks[movedColor] += state.config.timeControlIncrementMs

  let status: ChessStatus = 'active'
  let result: ChessResult | null = null
  let resultReason: string | undefined

  if (chess.isGameOver()) {
    if (chess.isCheckmate()) {
      result = movedColor === 'white' ? 'white' : 'black'
      status = 'checkmate'
      resultReason = 'checkmate'
    } else if (chess.isStalemate()) {
      result = 'draw'
      status = 'stalemate'
      resultReason = 'stalemate'
    } else if (chess.isInsufficientMaterial() || chess.isThreefoldRepetition() || chess.isDraw()) {
      result = 'draw'
      status = 'draw'
      resultReason = chess.isInsufficientMaterial() ? 'insufficient_material'
        : chess.isThreefoldRepetition() ? 'threefold_repetition' : 'fifty_move'
    }
  }

  const nextTurn = chess.turn() === 'w' ? 'white' as const : 'black' as const

  return {
    ok: true,
    state: {
      ...state,
      fen: chess.fen(),
      turn: nextTurn,
      status,
      result,
      resultReason,
      clocks: newClocks,
      lastMoveAt: Math.max(now, flagChecked.lastMoveAt ?? now),
      moves: [...state.moves, { uci: mv.lan, san: mv.san }],
      drawOfferedBy: null, // any move cancels a pending draw offer
    },
  }
}

function replayMoves(state: ChessState): Chess {
  const chess = new Chess()
  for (const move of state.moves) chess.move(move.uci)
  return chess
}

export function toPgn(state: ChessState): string {
  const chess = replayMoves(state)
  const result = state.result === 'white' ? '1-0' : state.result === 'black' ? '0-1' : '1/2-1/2'
  chess.setHeader('Result', result)
  chess.setHeader('TimeControl', `${state.config.timeControlInitialMs / 1000}+${state.config.timeControlIncrementMs / 1000}`)
  return chess.pgn()
}

export function resign(state: ChessState, userId: string): ChessState {
  if (state.status !== 'active') return state
  const color = playerColor(state, userId)
  if (!color) return state
  return {
    ...state,
    status: 'resigned',
    resultReason: 'resignation',
    drawOfferedBy: null,
    result: color === 'white' ? 'black' : 'white',
  }
}

export function offerDraw(state: ChessState, userId: string): ChessState {
  if (state.status !== 'active') return state
  const color = playerColor(state, userId)
  if (!color) return state
  if (state.drawOfferedBy) return state
  return { ...state, drawOfferedBy: color }
}

export function acceptDraw(state: ChessState, userId: string): ChessState {
  if (state.status !== 'active' || !state.drawOfferedBy) return state
  const color = playerColor(state, userId)
  if (!color) return state
  if (state.drawOfferedBy === color) return state  // can't accept own offer
  return { ...state, status: 'draw', result: 'draw', resultReason: 'draw_agreement', drawOfferedBy: null }
}

export function declineDraw(state: ChessState, userId: string): ChessState {
  if (!state.drawOfferedBy) return state
  const color = playerColor(state, userId)
  if (!color) return state
  if (state.drawOfferedBy === color) return state  // can't decline own offer
  return { ...state, drawOfferedBy: null }
}

function playerColor(state: ChessState, userId: string) {
  if (userId === state.config.whiteUserId) return 'white'
  if (userId === state.config.blackUserId) return 'black'
  return null
}

/**
 * Advance clocks. Returns the same reference when nothing changed (fast path).
 */
export function tick(state: ChessState, now: number): ChessState {
  return checkFlag(state, now)
}

export function toJSON(state: ChessState): string {
  return JSON.stringify(state)
}

export function fromJSON(json: string): ChessState {
  return JSON.parse(json) as ChessState
}

export function isOver(state: ChessState): boolean {
  return state.status !== 'active'
}
