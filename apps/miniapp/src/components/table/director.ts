/**
 * The table director: compares the previous table frame with the new one and
 * writes a cue sheet saying what moves where, and when.
 *
 * The server sends whole states, and one state often holds several things
 * at once (a call, the end of the street and the next board cards; or the
 * river call, every hand revealed and the pot awarded). The director stages
 * them in the order a dealer would: chips in, chips swept, cards dealt, hands
 * shown, pot pushed. Pure, so it is unit-tested; components only read delays.
 */
import type { ClientPlayerView, ClientView } from '../../types.js'
import { MS } from '../../lib/motion.js'

export type Anchor =
  | { at: 'seat'; userId: string }
  | { at: 'bet'; userId: string }
  | { at: 'pot' }
  | { at: 'deck' }

export interface Flight {
  id: string
  kind: 'chips' | 'card'
  from: Anchor
  to: Anchor
  delay: number
  duration: number
  amount?: number
}

/** "+amount" rising over a seat that just won. */
export interface Float { id: string; userId: string; amount: number; delay: number }

export interface Cue {
  id: number
  newHand: boolean
  flights: Flight[]
  floats: Float[]
  /** When each of a player's two hole cards lands. New hands only. */
  holeCards: Record<string, [number, number]>
  /** When my own cards turn face up. New hands only. */
  myCardsFlip: number
  /** When a bet spot shows its new amount. */
  bet: Record<string, number>
  /** When each newly dealt board card turns, by board index. */
  board: Record<number, number>
  /** When a player's cards turn face up at showdown. */
  reveal: Record<string, number>
  /** When the winning cards light up. */
  highlight: number
  /** When the pot number moves to its new value. */
  potCount: number
  /** When the pot leaves the middle for the winners (null: not in this cue). */
  potLeave: number | null
  /** When a seat's stack counts to its new value. */
  stack: Record<string, number>
  /** When everything in this cue has landed. */
  end: number
}

export function emptyCue(id = 0): Cue {
  return {
    id, newHand: false, flights: [], floats: [], holeCards: {}, myCardsFlip: 0, bet: {}, board: {},
    reveal: {}, highlight: 0, potCount: 0, potLeave: null, stack: {}, end: 0,
  }
}

/** Seat order for dealing: first seat left of the button, button last. */
export function dealOrder(view: ClientView): ClientPlayerView[] {
  const n = Math.max(view.buttonSeat + 1, ...view.players.map((p) => p.seatIndex + 1))
  const rel = (p: ClientPlayerView) => ((p.seatIndex - view.buttonSeat + n) % n) || n
  return view.players.filter((p) => p.status !== 'eliminated').sort((a, b) => rel(a) - rel(b))
}

/** The awards that appeared in this frame (not ones already shown). */
function freshAwards(prev: ClientView, next: ClientView): { userId: string; amount: number }[] {
  if (!next.roundAwards?.length || prev.roundAwards?.length) return []
  return next.roundAwards
}

export function buildCue(prev: ClientView | null, next: ClientView, id: number): Cue {
  const cue = emptyCue(id)
  // First frame or a reconnect: show the table as it is, no replays.
  if (!prev || prev.sngId !== next.sngId || prev.myUserId !== next.myUserId) return cue
  if (next.handNumber !== prev.handNumber) return dealCue(cue, next)
  if (next.handNumber === prev.handNumber && next.communityCards.length < prev.communityCards.length) return cue

  let n = 0
  const fid = () => `${id}-${n++}`
  const before = new Map(prev.players.map((p) => [p.userId, p]))
  const awards = freshAwards(prev, next)
  const won = new Map<string, number>()
  for (const a of awards) won.set(a.userId, (won.get(a.userId) ?? 0) + a.amount)
  const streetChanged = next.street !== prev.street

  // 1. Chips put in during this frame. A bet that also closed the street goes
  //    straight to the pot with the sweep.
  let landed = 0
  for (const p of next.players) {
    const q = before.get(p.userId)
    if (!q) continue
    const put = q.stack + (won.get(p.userId) ?? 0) - p.stack
    if (put <= 0) continue
    const toBet = p.currentBet > 0 && !streetChanged
    const duration = toBet ? MS.chip : MS.chip + 80
    cue.flights.push({ id: fid(), kind: 'chips', from: { at: 'seat', userId: p.userId }, to: toBet ? { at: 'bet', userId: p.userId } : { at: 'pot' }, delay: 0, duration, amount: put })
    if (toBet) cue.bet[p.userId] = duration
    landed = Math.max(landed, duration)
  }

  // 2. Bet spots that emptied are swept into the pot (BetSpot animates its own exit).
  const swept = prev.players.some((q) => q.currentBet > 0 && (streetChanged || (next.players.find((p) => p.userId === q.userId)?.currentBet ?? 0) === 0))
  let cursor = Math.max(landed, swept ? MS.sweep : 0)
  cue.potCount = cursor

  // 3. New board cards and hands to show.
  const newBoard: number[] = []
  for (let i = prev.communityCards.length; i < next.communityCards.length; i++) newBoard.push(i)
  const shown = new Set(prev.revealedHands?.map((h) => h.userId) ?? [])
  const toReveal = (next.revealedHands ?? []).map((h) => h.userId).filter((u) => !shown.has(u) && u !== next.myUserId)
  const order = dealOrder(next).map((p) => p.userId)
  toReveal.sort((a, b) => order.indexOf(a) - order.indexOf(b))

  const reveal = () => {
    if (!toReveal.length) return
    cursor += 80
    toReveal.forEach((u, i) => { cue.reveal[u] = cursor + i * MS.revealStagger })
    cursor += (toReveal.length - 1) * MS.revealStagger + MS.flip
  }

  // An all-in run-out shows the hands first, then deals the board a street
  // at a time; a river showdown deals nothing and just shows.
  if (newBoard.length && toReveal.length) reveal()
  if (newBoard.length) {
    cursor += 80
    const streets = [newBoard.filter((i) => i < 3), newBoard.filter((i) => i === 3), newBoard.filter((i) => i === 4)].filter((s) => s.length)
    streets.forEach((street, s) => {
      const start = cursor + s * (streets.length > 1 ? MS.runoutStreet : 0)
      street.forEach((idx, j) => { cue.board[idx] = start + j * MS.boardStagger })
    })
    cursor = Math.max(...Object.values(cue.board)) + MS.flip
  }
  if (!newBoard.length) reveal()

  // 4. The pot goes to the winners, then their stacks count up.
  if (awards.length) {
    const showdown = Boolean(next.revealedHands?.length)
    cue.highlight = cursor
    const start = cursor + (showdown ? MS.readPause : 160)
    cue.potLeave = start
    awards.forEach((a, j) => {
      cue.flights.push({ id: fid(), kind: 'chips', from: { at: 'pot' }, to: { at: 'seat', userId: a.userId }, delay: start + j * 120, duration: MS.award, amount: a.amount })
    })
    let j = 0
    for (const [userId, amount] of won) {
      const lands = start + j++ * 120 + MS.award
      cue.floats.push({ id: fid(), userId, amount, delay: lands })
      cue.stack[userId] = lands
    }
    cursor = start + (awards.length - 1) * 120 + MS.award + MS.count
  }

  cue.end = Math.max(cursor, ...cue.flights.map((f) => f.delay + f.duration))
  return cue
}

/** A new hand: the old board clears, blinds go in, cards are dealt round the table. */
function dealCue(cue: Cue, next: ClientView): Cue {
  let n = 0
  const fid = () => `${cue.id}-${n++}`
  cue.newHand = true

  const inHand = dealOrder(next)
  const bets = next.players.reduce((sum, p) => sum + p.currentBet, 0)
  const antes = Math.max(0, next.potTotal - bets)
  for (const p of next.players) {
    if (p.currentBet > 0) {
      cue.flights.push({ id: fid(), kind: 'chips', from: { at: 'seat', userId: p.userId }, to: { at: 'bet', userId: p.userId }, delay: MS.clear, duration: MS.chip, amount: p.currentBet })
      cue.bet[p.userId] = MS.clear + MS.chip
    }
  }
  if (antes > 0) {
    for (const p of inHand) {
      cue.flights.push({ id: fid(), kind: 'chips', from: { at: 'seat', userId: p.userId }, to: { at: 'pot' }, delay: MS.clear, duration: MS.chip + 80, amount: Math.round(antes / inHand.length) })
    }
  }
  cue.potCount = MS.clear + MS.chip + 80

  const start = MS.clear + 120
  const stagger = Math.min(MS.dealStagger, MS.dealBudget / Math.max(1, inHand.length * 2 - 1))
  for (let round = 0; round < 2; round++) {
    inHand.forEach((p, i) => {
      const delay = start + (round * inHand.length + i) * stagger
      cue.flights.push({ id: fid(), kind: 'card', from: { at: 'deck' }, to: { at: 'seat', userId: p.userId }, delay, duration: MS.dealFlight })
      const lands = delay + MS.dealFlight
      const slot = (cue.holeCards[p.userId] ??= [0, 0])
      slot[round] = lands
    })
  }
  const mine = cue.holeCards[next.myUserId]
  cue.myCardsFlip = mine ? mine[1] + 60 : 0
  cue.end = Math.max(cue.myCardsFlip + MS.flip, ...cue.flights.map((f) => f.delay + f.duration))
  return cue
}
