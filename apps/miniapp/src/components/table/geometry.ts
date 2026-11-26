// Where things sit on the felt. Seats are placed in percent of the felt; the
// motion layer needs pixels, so everything that moves resolves its anchors here.
import type { ClientPlayerView } from '../../types.js'
import type { Anchor } from './director.js'
import { CARD_DIMS } from '../ui/Card.js'

export interface Point { x: number; y: number }

// Index 0 = me (bottom), then clockwise. Top seat stays >=12% so it never clips
// on 375x667 screens or under top safe areas.
const SEAT_POS: Record<number, Point[]> = {
  2: [{ x: 50, y: 76 }, { x: 50, y: 15 }],
  3: [{ x: 50, y: 76 }, { x: 80, y: 23 }, { x: 20, y: 23 }],
  4: [{ x: 50, y: 76 }, { x: 81, y: 31 }, { x: 50, y: 14 }, { x: 19, y: 31 }],
  5: [{ x: 50, y: 76 }, { x: 81, y: 65 }, { x: 72, y: 15 }, { x: 28, y: 15 }, { x: 19, y: 65 }],
  6: [{ x: 50, y: 77 }, { x: 82, y: 65 }, { x: 80, y: 23 }, { x: 50, y: 12 }, { x: 20, y: 23 }, { x: 18, y: 65 }],
}

/** Seat centres in game order, rotated so I am always at the bottom. */
export function seatPercents(players: ClientPlayerView[], myUserId: string): Map<string, Point> {
  const ordered = [...players].sort((a, b) => a.seatIndex - b.seatIndex)
  const me = Math.max(0, ordered.findIndex((p) => p.userId === myUserId))
  const n = ordered.length
  const fixed = SEAT_POS[n]
  const out = new Map<string, Point>()
  ordered.forEach((p, i) => {
    const rel = (i - me + n) % n
    if (fixed) out.set(p.userId, fixed[rel]!)
    else {
      const a = ((90 - rel * (360 / n)) * Math.PI) / 180
      out.set(p.userId, { x: 50 + 38 * Math.cos(a), y: 46 + 29 * Math.sin(a) })
    }
  })
  return out
}

/** Board centre, in percent of the felt height. */
export const boardYPercent = (playerCount: number) => (playerCount >= 5 ? 46 : 51)

const BOARD_CARD_H = CARD_DIMS.sm.h

export interface Geometry {
  width: number
  height: number
  seat: (userId: string) => Point
  bet: (userId: string) => Point
  pot: Point
  deck: Point
  board: Point
  resolve: (a: Anchor) => Point
  /** Where an opponent's shown hand sits, relative to their seat centre. */
  shownHand: (userId: string) => Point
}

/** Seat boxes never change size; everything that comes and goes has its own place. */
export const SEAT_BOX = { w: 88, h: 94 }
export const MY_SEAT_BOX = { w: 124, h: 178 } // holds hero's fanned md hole cards
/** An opponent's two cards shown at showdown, outside the box (the hand name is the badge). */
const SHOWN_HAND = { w: 97, h: 64 }

/** Distance from a box's centre to its edge along a unit direction. */
function toEdge(half: { w: number; h: number }, ux: number, uy: number): number {
  return Math.min(Math.abs(ux) > 1e-6 ? half.w / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? half.h / Math.abs(uy) : Infinity)
}
const half = (b: { w: number; h: number }) => ({ w: b.w / 2, h: b.h / 2 })

export function makeGeometry(width: number, height: number, seats: Map<string, Point>, playerCount: number, myUserId: string): Geometry {
  const px = (p: Point): Point => ({ x: (p.x / 100) * width, y: (p.y / 100) * height })
  const board = { x: width / 2, y: (boardYPercent(playerCount) / 100) * height }
  const pot = { x: board.x, y: board.y - BOARD_CARD_H / 2 - 28 }
  const deck = { x: board.x, y: board.y }
  const seat = (userId: string) => px(seats.get(userId) ?? { x: 50, y: 50 })

  const toBoard = (userId: string) => {
    const s = seat(userId)
    const dx = board.x - s.x
    const dy = board.y - s.y
    const len = Math.hypot(dx, dy) || 1
    return { s, ux: dx / len, uy: dy / len, len }
  }

  // A bet sits on the line from the seat to the board, just past the seat's edge.
  const bet = (userId: string): Point => {
    const { s, ux, uy, len } = toBoard(userId)
    const box = half(userId === myUserId ? MY_SEAT_BOX : SEAT_BOX)
    const d = Math.min(toEdge(box, ux, uy) + 30, len * 0.58)
    return { x: s.x + ux * d, y: s.y + uy * d }
  }

  // A shown hand sits just outside the seat box, on the board side, kept
  // mostly above or below the seat so it clearly belongs to it.
  const shownHand = (userId: string): Point => {
    const d0 = toBoard(userId)
    const k = Math.hypot(d0.ux * 0.45, d0.uy) || 1
    const ux = (d0.ux * 0.45) / k
    const uy = d0.uy / k
    // +14 clears the badge on the seat's bottom edge
    const d = toEdge(half(SEAT_BOX), ux, uy) + toEdge(half(SHOWN_HAND), ux, uy) + 14
    return { x: ux * d, y: uy * d }
  }

  const resolve = (a: Anchor): Point =>
    a.at === 'seat' ? seat(a.userId) : a.at === 'bet' ? bet(a.userId) : a.at === 'pot' ? pot : deck

  return { width, height, seat, bet, pot, deck, board, resolve, shownHand }
}
