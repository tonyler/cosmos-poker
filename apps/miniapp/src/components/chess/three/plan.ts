// What has to happen on the 3D board to get from the pieces on it to a position.
import { parseFen } from '../../../lib/fen.js'

/** Square → "w:pawn", "b:king" … */
export type Placement = Map<string, string>

export interface Plan {
  /** Pieces that travel, in order: the mover first, then a castling rook. */
  moves: { from: string; to: string }[]
  /** The square of a piece that was taken. */
  captured: string | null
  /** After travelling, squares that must be cleared or filled (promotion, resync). */
  remove: string[]
  add: { square: string; piece: string }[]
}

const FILES = 'abcdefgh'

export function placementOf(fen: string): Placement {
  return new Map(parseFen(fen).map((p) => [p.square, `${p.color[0]}:${p.type}`]))
}

export function planBoard(current: Placement, fen: string, lastMove: string | null): Plan {
  const target = placementOf(fen)
  const board = new Map(current)
  const plan: Plan = { moves: [], captured: null, remove: [], add: [] }
  const travel = (from: string, to: string) => {
    plan.moves.push({ from, to })
    board.set(to, board.get(from)!)
    board.delete(from)
  }

  const from = lastMove?.slice(0, 2)
  const to = lastMove?.slice(2, 4)
  const mover = from ? board.get(from) : undefined
  // Only animate when the move really leads from what is drawn to the new position.
  if (from && to && mover && !target.has(from) && target.get(to)?.[0] === mover[0]) {
    const victim = board.get(to)
    const shift = FILES.indexOf(to[0]!) - FILES.indexOf(from[0]!)
    if (victim) {
      plan.captured = to
      board.delete(to)
    } else if (mover.endsWith('pawn') && shift) {
      const passed = to[0]! + from[1]!
      if (board.has(passed)) {
        plan.captured = passed
        board.delete(passed)
      }
    }
    travel(from, to)
    if (mover.endsWith('king') && Math.abs(shift) === 2) {
      const rook = (shift > 0 ? 'h' : 'a') + from[1]!
      if (board.has(rook)) travel(rook, (shift > 0 ? 'f' : 'd') + from[1]!)
    }
  }

  for (const [square, piece] of board) if (target.get(square) !== piece) plan.remove.push(square)
  for (const [square, piece] of target) if (board.get(square) !== piece) plan.add.push({ square, piece })
  return plan
}

const START: Record<string, number> = { pawn: 8, knight: 2, bishop: 2, rook: 2, queen: 1 }

/** The pieces of one colour that are off the board, smallest first. */
export function takenOf(fen: string, color: 'w' | 'b'): string[] {
  const left = [...placementOf(fen).values()].filter((p) => p[0] === color).map((p) => p.slice(2))
  return Object.entries(START).flatMap(([type, start]) => Array.from({ length: Math.max(0, start - left.filter((t) => t === type).length) }, () => type))
}
