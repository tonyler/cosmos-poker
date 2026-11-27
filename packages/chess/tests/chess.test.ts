import { describe, it, expect } from 'vitest'
import {
  createGame,
  chooseBotMove,
  applyMove,
  resign,
  offerDraw,
  acceptDraw,
  declineDraw,
  tick,
  getViewFor,
  toJSON,
  fromJSON,
  isOver,
} from '../src/index.js'
import type { ChessConfig } from '../src/index.js'

function makeConfig(overrides: Partial<ChessConfig> = {}): ChessConfig {
  return {
    matchId: 'test-match',
    whiteUserId: 'white',
    blackUserId: 'black',
    timeControlInitialMs: 60_000,
    timeControlIncrementMs: 1_000,
    ...overrides,
  }
}

const NOW = 1_000_000

describe('createGame', () => {
  it('creates initial state at starting FEN', () => {
    const state = createGame(makeConfig(), NOW)
    expect(state.fen).toContain('rnbqkbnr')
    expect(state.turn).toBe('white')
    expect(state.status).toBe('active')
    expect(state.result).toBeNull()
    expect(state.clocks.white).toBe(60_000)
    expect(state.clocks.black).toBe(60_000)
    expect(state.moves).toHaveLength(0)
    expect(state.drawOfferedBy).toBeNull()
    expect(state.lastMoveAt).toBe(NOW)
  })
})

describe('applyMove', () => {
  it('applies a legal UCI move', () => {
    const state = createGame(makeConfig(), NOW)
    const result = applyMove(state, 'e2e4', 'white', NOW + 2_000)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.turn).toBe('black')
    expect(result.state.moves).toHaveLength(1)
    expect(result.state.moves[0]!.uci).toBe('e2e4')
    expect(result.state.moves[0]!.san).toBe('e4')
  })

  it('rejects an illegal move', () => {
    const state = createGame(makeConfig(), NOW)
    const result = applyMove(state, 'e2e5', 'white', NOW)
    expect(result.ok).toBe(false)
  })

  it('rejects a move from the wrong player', () => {
    const state = createGame(makeConfig(), NOW)
    const result = applyMove(state, 'e7e5', 'black', NOW)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/not your turn/i)
    }
  })

  it('rejects a move on a finished game', () => {
    let state = createGame(makeConfig(), NOW)
    state = resign(state, 'white')
    const result = applyMove(state, 'e2e4', 'white', NOW)
    expect(result.ok).toBe(false)
  })

  it('decrements the mover clock and adds increment', () => {
    const cfg = makeConfig({ timeControlInitialMs: 60_000, timeControlIncrementMs: 1_000 })
    const state = createGame(cfg, NOW)
    const after = applyMove(state, 'e2e4', 'white', NOW + 5_000)
    expect(after.ok).toBe(true)
    if (!after.ok) return
    // 60_000 - 5_000 elapsed + 1_000 increment = 56_000
    expect(after.state.clocks.white).toBe(56_000)
    expect(after.state.clocks.black).toBe(60_000)
  })

  it('detects checkmate (scholar\'s mate)', () => {
    const cfg = makeConfig()
    let state = createGame(cfg, NOW)
    // Scholar's mate: 1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6?? 4.Qxf7#
    for (const [uci, uid, t] of [
      ['e2e4', 'white', 0],
      ['e7e5', 'black', 1],
      ['f1c4', 'white', 2],
      ['b8c6', 'black', 3],
      ['d1h5', 'white', 4],
      ['g8f6', 'black', 5],
      ['h5f7', 'white', 6],
    ] as [string, string, number][]) {
      const r = applyMove(state, uci, uid, NOW + t * 1_000)
      expect(r.ok).toBe(true)
      if (!r.ok) throw new Error(r.reason)
      state = r.state
    }
    expect(state.status).toBe('checkmate')
    expect(state.result).toBe('white')
    expect(isOver(state)).toBe(true)
  })

  it('detects threefold repetition across serialized moves', () => {
    let state = createGame(makeConfig(), NOW)
    const cycle = ['g1f3', 'g8f6', 'f3g1', 'f6g8']
    for (const move of [...cycle, ...cycle]) {
      const result = applyMove(fromJSON(toJSON(state)), move, state.turn, NOW)
      if (!result.ok) throw new Error(result.reason)
      state = result.state
    }
    expect(state.result).toBe('draw')
    expect(state.resultReason).toBe('threefold_repetition')
  })

  it('handles pawn promotion', () => {
    const fen = '8/P7/8/8/8/8/8/k5K1 w - - 0 1'
    const cfg = makeConfig()
    const baseState = createGame(cfg, NOW)
    const customState = { ...baseState, fen }
    const r = applyMove(customState, 'a7a8q', 'white', NOW + 1_000)
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error(r.reason)
    expect(r.state.moves[0]!.uci).toBe('a7a8q')
  })
})

describe('resign', () => {
  it('white resigns → black wins', () => {
    const state = createGame(makeConfig(), NOW)
    const after = resign(state, 'white')
    expect(after.status).toBe('resigned')
    expect(after.result).toBe('black')
  })

  it('no-op on finished game', () => {
    const state = createGame(makeConfig(), NOW)
    const finished = resign(state, 'white')
    const again = resign(finished, 'black')
    expect(again).toBe(finished)  // same reference
  })
})

describe('draw offers', () => {
  it('offer → accept = draw', () => {
    let state = createGame(makeConfig(), NOW)
    state = offerDraw(state, 'white')
    expect(state.drawOfferedBy).toBe('white')
    state = acceptDraw(state, 'black')
    expect(state.status).toBe('draw')
    expect(state.result).toBe('draw')
  })

  it('offer → decline clears offer', () => {
    let state = createGame(makeConfig(), NOW)
    state = offerDraw(state, 'white')
    state = declineDraw(state, 'black')
    expect(state.drawOfferedBy).toBeNull()
    expect(state.status).toBe('active')
  })

  it('move clears pending draw offer', () => {
    let state = createGame(makeConfig(), NOW)
    state = offerDraw(state, 'white')
    expect(state.drawOfferedBy).toBe('white')
    const r = applyMove(state, 'e2e4', 'white', NOW + 1_000)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.state.drawOfferedBy).toBeNull()
  })

  it('cannot accept own draw offer', () => {
    let state = createGame(makeConfig(), NOW)
    state = offerDraw(state, 'white')
    const after = acceptDraw(state, 'white')
    expect(after.status).toBe('active')  // unchanged
  })
})

describe('tick / flag', () => {
  it('no change when time remaining', () => {
    const state = createGame(makeConfig(), NOW)
    const after = tick(state, NOW + 1_000)
    expect(after).not.toBe(state)  // clocks changed
    expect(after.status).toBe('active')
  })

  it('returns same reference before first move (lastMoveAt set)', () => {
    const state = createGame(makeConfig(), NOW)
    // tick at same time as lastMoveAt — no elapsed
    const after = tick(state, NOW)
    expect(after).toBe(state)
  })

  it('charges elapsed time once across repeated ticks and a move', () => {
    const state = createGame(makeConfig(), NOW)
    const afterTicks = tick(tick(state, NOW + 1_000), NOW + 2_000)
    expect(afterTicks.clocks.white).toBe(58_000)
    const move = applyMove(afterTicks, 'e2e4', 'white', NOW + 3_000)
    if (!move.ok) throw new Error(move.reason)
    expect(move.state.clocks.white).toBe(58_000)
    expect(move.state.clocks.black).toBe(60_000)
  })

  it('flags when clock hits zero', () => {
    const cfg = makeConfig({ timeControlInitialMs: 5_000, timeControlIncrementMs: 0 })
    const state = createGame(cfg, NOW)
    const after = tick(state, NOW + 10_000)
    expect(after.status).toBe('timeout')
    expect(after.result).toBe('black')  // white timed out → black wins
  })
})

describe('getViewFor', () => {
  it('populates legalMoves only for the active player', () => {
    const state = createGame(makeConfig(), NOW)
    const whiteView = getViewFor(state, 'white')
    const blackView = getViewFor(state, 'black')
    expect(whiteView.legalMoves.length).toBeGreaterThan(0)
    expect(blackView.legalMoves).toHaveLength(0)
    expect(whiteView.color).toBe('white')
    expect(blackView.color).toBe('black')
  })

  it('includes matchId and correct clocks', () => {
    const state = createGame(makeConfig({ matchId: 'm1' }), NOW)
    const view = getViewFor(state, 'white')
    expect(view.matchId).toBe('m1')
    expect(view.clocks.white).toBe(60_000)
  })
})

describe('toJSON / fromJSON', () => {
  it('round-trips state', () => {
    let state = createGame(makeConfig(), NOW)
    const r = applyMove(state, 'e2e4', 'white', NOW + 1_000)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    state = r.state
    const json = toJSON(state)
    const restored = fromJSON(json)
    expect(restored.fen).toBe(state.fen)
    expect(restored.moves).toHaveLength(1)
    expect(restored.clocks).toEqual(state.clocks)
  })
})

describe('chooseBotMove', () => {
  it('takes an immediate checkmate', () => {
    const state = { ...createGame(makeConfig(), NOW), fen: '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1' }
    const move = chooseBotMove(state.fen, () => 0)
    expect(move).not.toBeNull()
    const result = applyMove(state, move!, 'white', NOW)
    expect(result).toMatchObject({ ok: true, state: { status: 'checkmate', result: 'white' } })
  })
})
