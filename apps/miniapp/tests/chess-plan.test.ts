import { describe, expect, it } from 'vitest'
import { placementOf, planBoard, takenOf } from '../src/components/chess/three/plan.js'

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

describe('moves on the 3D board', () => {
  it('walks a plain move', () => {
    const plan = planBoard(placementOf(START), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'e2e4')
    expect(plan).toEqual({ moves: [{ from: 'e2', to: 'e4' }], captured: null, remove: [], add: [] })
  })

  it('brings the rook along when the king castles', () => {
    const plan = planBoard(placementOf('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1'), '4k3/8/8/8/8/8/8/2KR3R b - - 1 1', 'e1c1')
    expect(plan.moves).toEqual([{ from: 'e1', to: 'c1' }, { from: 'a1', to: 'd1' }])
    expect([plan.remove, plan.add]).toEqual([[], []])
  })

  it('takes the pawn passed en passant', () => {
    const plan = planBoard(placementOf('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1'), '4k3/8/3P4/8/8/8/8/4K3 b - - 0 1', 'e5d6')
    expect(plan.captured).toBe('d5')
    expect([plan.remove, plan.add]).toEqual([[], []])
  })

  it('swaps the pawn for the chosen piece on promotion', () => {
    const plan = planBoard(placementOf('1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1'), '1N2k3/8/8/8/8/8/8/4K3 b - - 0 1', 'a7b8n')
    expect(plan.captured).toBe('b8')
    expect(plan.remove).toEqual(['b8'])
    expect(plan.add).toEqual([{ square: 'b8', piece: 'w:knight' }])
  })

  it('redraws without animating when the move does not fit what is shown', () => {
    const after = '4k3/8/8/8/4P3/8/8/4K3 b - - 0 1'
    // The same position again after a reconnect, then a position from elsewhere.
    expect(planBoard(placementOf(after), after, 'e2e4')).toEqual({ moves: [], captured: null, remove: [], add: [] })
    const jump = planBoard(placementOf(START), after, 'd7d5')
    expect(jump.moves).toEqual([])
    expect(jump.remove.length).toBeGreaterThan(0)
  })

  it('counts the pieces off the board', () => {
    expect(takenOf(START, 'b')).toEqual([])
    expect(takenOf('rnb1kbnr/ppp1pppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1', 'b')).toEqual(['pawn', 'queen'])
  })
})
