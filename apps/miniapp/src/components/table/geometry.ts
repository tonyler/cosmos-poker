// Where things sit on the felt. Seats are placed in percent of the felt; the
// motion layer needs pixels, so everything that moves resolves its anchors here.
import type { ClientPlayerView } from '../../types.js'
import type { Anchor } from './director.js'

export interface Point { x: number; y: number }

// Index 0 = me (bottom), then clockwise. The board sits at ~46% (5–6 players)
// or 53% (2–4): side seats are placed to stay clear of it.
const SEAT_POS: Record<number, Point[]> = {
  2: [{ x: 50, y: 78 }, { x: 50, y: 14 }],
  3: [{ x: 50, y: 78 }, { x: 80, y: 22 }, { x: 20, y: 22 }],
  4: [{ x: 50, y: 78 }, { x: 82, y: 30 }, { x: 50, y: 14 }, { x: 18, y: 30 }],
  5: [{ x: 50, y: 78 }, { x: 82, y: 67 }, { x: 72, y: 12 }, { x: 28, y: 12 }, { x: 18, y: 67 }],
  6: [{ x: 50, y: 78 }, { x: 82, y: 68 }, { x: 80, y: 18 }, { x: 50, y: 8 }, { x: 20, y: 18 }, { x: 18, y: 68 }],
}

/** Seat centres in percent, rotated so I am always at the bottom. */
export function seatPercents(players: ClientPlayerView[], myUserId: string): Map<string, Point> {
  const me = Math.max(0, players.findIndex((p) => p.userId === myUserId))
  const n = players.length
  const fixed = SEAT_POS[n]
  const out = new Map<string, Point>()
  players.forEach((p, i) => {
    const rel = (i - me + n) % n
    if (fixed) out.set(p.userId, fixed[rel]!)
    else {
      const a = ((90 - rel * (360 / n)) * Math.PI) / 180
      out.set(p.userId, { x: 50 + 38 * Math.cos(a), y: 45 + 30 * Math.sin(a) })
    }
  })
  return out
}

/** Board centre, in percent of the felt height. */
export const boardYPercent = (playerCount: number) => (playerCount >= 5 ? 46 : 53)

export const BOARD_CARD_H = 62

export interface Geometry {
  width: number
  height: number
  seat: (userId: string) => Point
  bet: (userId: string) => Point
  pot: Point
  deck: Point
  board: Point
  resolve: (a: Anchor) => Point
}

/** Half-size of a seat box, for keeping bet spots just outside it. */
const SEAT_HALF = { w: 46, h: 44 }
const MY_SEAT_HALF = { w: 52, h: 94 } // my seat also holds my two cards

export function makeGeometry(width: number, height: number, seats: Map<string, Point>, playerCount: number, myUserId: string): Geometry {
  const px = (p: Point): Point => ({ x: (p.x / 100) * width, y: (p.y / 100) * height })
  const board = { x: width / 2, y: (boardYPercent(playerCount) / 100) * height }
  const pot = { x: board.x, y: board.y - BOARD_CARD_H / 2 - 26 }
  const deck = { x: board.x, y: board.y }
  const seat = (userId: string) => px(seats.get(userId) ?? { x: 50, y: 50 })

  // A bet sits on the line from the seat to the board, just past the seat's edge.
  const bet = (userId: string): Point => {
    const s = seat(userId)
    const dx = board.x - s.x
    const dy = board.y - s.y
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len
    const uy = dy / len
    const half = userId === myUserId ? MY_SEAT_HALF : SEAT_HALF
    const edge = Math.min(Math.abs(ux) > 1e-6 ? half.w / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? half.h / Math.abs(uy) : Infinity)
    const d = Math.min(edge + 22, len * 0.6)
    return { x: s.x + ux * d, y: s.y + uy * d }
  }

  const resolve = (a: Anchor): Point =>
    a.at === 'seat' ? seat(a.userId) : a.at === 'bet' ? bet(a.userId) : a.at === 'pot' ? pot : deck

  return { width, height, seat, bet, pot, deck, board, resolve }
}
