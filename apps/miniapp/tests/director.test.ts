import { describe, expect, it } from 'vitest'
import { buildCue, dealOrder } from '../src/components/table/director.js'
import { MS } from '../src/lib/motion.js'
import type { ClientPlayerView, ClientView } from '../src/types.js'

const player = (userId: string, seatIndex: number, over: Partial<ClientPlayerView> = {}): ClientPlayerView => ({
  userId, seatIndex, stack: 1000, currentBet: 0, status: 'active', isActing: false, role: null, lastAction: null, ...over,
})

const view = (over: Partial<ClientView> = {}): ClientView => ({
  sngId: 's', handNumber: 1, myUserId: 'a', myHoleCards: ['Ah', 'Kd'], communityCards: [],
  players: [player('a', 0), player('b', 1), player('c', 2)],
  pots: [], potTotal: 0, currentBet: 0, actingUserId: null, actingDeadline: null, transitionEndsAt: null,
  street: 'preflop', legalActions: [], minRaise: 20,
  blindLevel: { level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 1 },
  buttonSeat: 0, levelEndsAt: 0, turnTimeoutMs: 30_000, status: 'running', finishPlacements: [],
  ...over,
})

describe('buildCue', () => {
  it('animates nothing on the first frame or a reconnect', () => {
    const cue = buildCue(null, view(), 1)
    expect(cue.flights).toHaveLength(0)
    expect(cue.newHand).toBe(false)
  })

  it('moves a bet from the seat to its bet spot', () => {
    const prev = view()
    const next = view({ players: [player('a', 0), player('b', 1, { stack: 960, currentBet: 40 }), player('c', 2)], potTotal: 40 })
    const cue = buildCue(prev, next, 2)
    expect(cue.flights).toEqual([expect.objectContaining({ kind: 'chips', from: { at: 'seat', userId: 'b' }, to: { at: 'bet', userId: 'b' }, amount: 40 })])
    expect(cue.bet.b).toBe(MS.chip)
  })

  it('sweeps bets before dealing the flop, and sends a street-closing call straight to the pot', () => {
    const prev = view({ players: [player('a', 0, { stack: 980, currentBet: 20 }), player('b', 1, { stack: 990, currentBet: 10 }), player('c', 2, { status: 'folded' })] })
    const next = view({
      street: 'flop', communityCards: ['2c', '7d', 'Ts'],
      players: [player('a', 0, { stack: 980 }), player('b', 1, { stack: 980 }), player('c', 2, { status: 'folded' })], potTotal: 40,
    })
    const cue = buildCue(prev, next, 3)
    expect(cue.flights).toEqual([expect.objectContaining({ from: { at: 'seat', userId: 'b' }, to: { at: 'pot' }, amount: 10 })])
    expect(cue.board[0]).toBeGreaterThanOrEqual(MS.sweep)
    expect(cue.board[1]! - cue.board[0]!).toBe(MS.boardStagger)
    expect(cue.board[2]! - cue.board[1]!).toBe(MS.boardStagger)
  })

  it('deals a new hand round the table from the left of the button, then turns my cards', () => {
    const prev = view({ handNumber: 1 })
    const next = view({
      handNumber: 2, buttonSeat: 1, potTotal: 30,
      players: [player('a', 0, { stack: 980, currentBet: 20 }), player('b', 1), player('c', 2, { stack: 990, currentBet: 10 })],
    })
    expect(dealOrder(next).map((p) => p.userId)).toEqual(['c', 'a', 'b'])
    const cue = buildCue(prev, next, 4)
    expect(cue.newHand).toBe(true)
    const cards = cue.flights.filter((f) => f.kind === 'card')
    expect(cards).toHaveLength(6)
    expect(cards.map((f) => (f.to as { userId: string }).userId)).toEqual(['c', 'a', 'b', 'c', 'a', 'b'])
    expect(cue.holeCards.a![1]).toBeGreaterThan(cue.holeCards.a![0])
    expect(cue.myCardsFlip).toBeGreaterThan(cue.holeCards.a![1])
    expect(cue.flights.filter((f) => f.kind === 'chips').map((f) => f.amount)).toEqual([20, 10])
  })

  it('does not deal to eliminated players', () => {
    const next = view({ handNumber: 2, players: [player('a', 0), player('b', 1, { status: 'eliminated', stack: 0 }), player('c', 2)] })
    const cue = buildCue(view(), next, 5)
    expect(cue.flights.filter((f) => f.kind === 'card')).toHaveLength(4)
    expect(cue.holeCards.b).toBeUndefined()
  })

  it('at a river showdown: sweep, show hands, pause, then push the pot and count the stack', () => {
    const board = ['2c', '7d', 'Ts', 'Jh', '3s']
    const prev = view({ street: 'river', communityCards: board, players: [player('a', 0, { stack: 900, currentBet: 100 }), player('b', 1, { stack: 1000 }), player('c', 2, { status: 'folded' })] })
    const next = view({
      street: 'showdown', communityCards: board,
      players: [player('a', 0, { stack: 900 }), player('b', 1, { stack: 1200 }), player('c', 2, { status: 'folded' })],
      revealedHands: [
        { userId: 'a', cards: ['Ah', 'Kd'], handName: 'High card', bestFive: [] },
        { userId: 'b', cards: ['Jd', 'Js'], handName: 'Three of a kind', bestFive: [] },
      ],
      roundAwards: [{ userId: 'b', amount: 300 }],
    })
    const cue = buildCue(prev, next, 6)
    // b called 100 with the closing action: chips go straight to the pot
    expect(cue.flights[0]).toMatchObject({ from: { at: 'seat', userId: 'b' }, to: { at: 'pot' }, amount: 100 })
    expect(cue.reveal.a).toBeUndefined() // my cards are already face up
    expect(cue.reveal.b).toBeGreaterThanOrEqual(MS.sweep)
    expect(cue.potLeave!).toBeGreaterThan(cue.reveal.b! + MS.flip)
    const push = cue.flights.find((f) => f.from.at === 'pot')!
    expect(push).toMatchObject({ to: { at: 'seat', userId: 'b' }, amount: 300 })
    expect(cue.stack.b).toBe(push.delay + push.duration)
    expect(cue.floats).toEqual([expect.objectContaining({ userId: 'b', amount: 300, delay: cue.stack.b })])
    expect(cue.end).toBeLessThanOrEqual(2_500)
  })

  it('at an all-in run-out: shows hands first, then deals flop, turn and river a street apart', () => {
    const prev = view({ players: [player('a', 0, { stack: 0, status: 'allin' }), player('b', 1, { stack: 0, status: 'allin' })] })
    const next = view({
      street: 'showdown', communityCards: ['2c', '7d', 'Ts', 'Jh', '3s'],
      players: [player('a', 0, { stack: 0, status: 'eliminated' }), player('b', 1, { stack: 2000 })],
      revealedHands: [{ userId: 'a', cards: ['Ah', 'Kd'], handName: 'High card', bestFive: [] }, { userId: 'b', cards: ['Jd', 'Js'], handName: 'Set', bestFive: [] }],
      roundAwards: [{ userId: 'b', amount: 2000 }],
    })
    const cue = buildCue(prev, next, 7)
    expect(cue.board[0]).toBeGreaterThan(cue.reveal.b!)
    expect(cue.board[3]! - cue.board[0]!).toBe(MS.runoutStreet)
    expect(cue.board[4]! - cue.board[3]!).toBe(MS.runoutStreet)
    expect(cue.potLeave!).toBeGreaterThan(cue.board[4]!)
    // Fits inside the server's run-out pause (2.5 s + 3 streets × 1 s)
    expect(cue.end).toBeLessThanOrEqual(2_500 + 3 * 1_000)
  })

  it('pays each winner of a split pot', () => {
    const board = ['2c', '7d', 'Ts', 'Jh', '3s']
    const prev = view({ street: 'river', communityCards: board })
    const next = view({
      street: 'showdown', communityCards: board,
      players: [player('a', 0, { stack: 1100 }), player('b', 1, { stack: 1100 }), player('c', 2, { status: 'folded' })],
      revealedHands: [{ userId: 'a', cards: ['Ah', 'Kd'], handName: 'Pair', bestFive: [] }, { userId: 'b', cards: ['As', 'Kc'], handName: 'Pair', bestFive: [] }],
      roundAwards: [{ userId: 'a', amount: 100 }, { userId: 'b', amount: 100 }],
    })
    const cue = buildCue(prev, next, 8)
    const pushes = cue.flights.filter((f) => f.from.at === 'pot')
    expect(pushes.map((f) => (f.to as { userId: string }).userId)).toEqual(['a', 'b'])
    expect(cue.floats.map((f) => f.amount)).toEqual([100, 100])
  })

  it('does not replay an award on a later frame of the same showdown', () => {
    const board = ['2c', '7d', 'Ts', 'Jh', '3s']
    const shown = view({ street: 'showdown', communityCards: board, roundAwards: [{ userId: 'b', amount: 300 }], revealedHands: [] })
    const cue = buildCue(shown, { ...shown }, 9)
    expect(cue.flights).toHaveLength(0)
    expect(cue.potLeave).toBeNull()
  })
})
