import { describe, it, expect } from 'vitest'
import { createTable, applyAction, tick, getViewFor, chooseBotAction, estimateEquity, BOT_STYLES } from '../src/index.js'
import type { TableConfig, TableState, ActionType } from '../src/index.js'

/** A small seeded generator so every run plays the same games. */
function seeded(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function config(players: number): TableConfig {
  return {
    sngId: 'bots',
    seats: Array.from({ length: players }, (_, i) => ({ seatIndex: i, userId: `bot${i}`, startingChips: 1500 })),
    blindStructure: [
      { level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 40_000 },
      { level: 1, smallBlind: 50, bigBlind: 100, ante: 10, durationMs: 40_000 },
      { level: 2, smallBlind: 150, bigBlind: 300, ante: 25, durationMs: 60_000 },
      { level: 3, smallBlind: 500, bigBlind: 1000, ante: 100, durationMs: 600_000 },
    ],
    buttonSeat: 0,
    turnTimeoutMs: 30_000,
  }
}

const styles = Object.values(BOT_STYLES)

/** Bots play a whole game against each other through the real table engine. */
function playGame(players: number, seed: number) {
  const rand = seeded(seed)
  let now = 0
  let state: TableState = createTable(config(players), now)
  const seen = new Map<ActionType, number>()
  for (let step = 0; step < 20_000 && state.status === 'running'; step++) {
    now += 1_000
    if (!state.actingUserId) { state = tick(state, now); continue }
    const userId = state.actingUserId
    const view = getViewFor(state, userId)
    const decision = chooseBotAction(view, styles[Number(userId.slice(3)) % styles.length]!, rand)
    expect(decision, `bot ${userId} had no move`).not.toBeNull()
    expect(decision!.thinkMs).toBeGreaterThan(0)
    expect(decision!.thinkMs).toBeLessThanOrEqual(view.turnTimeoutMs * 0.4)
    const result = applyAction(state, { userId, action: decision!.action, amount: decision!.amount }, now)
    if (!result.ok) throw new Error(`illegal bot move ${JSON.stringify(decision)}: ${result.reason}`)
    seen.set(decision!.action, (seen.get(decision!.action) ?? 0) + 1)
    state = result.state
  }
  return { state, seen }
}

describe('free-table bots', () => {
  it('play whole games through the engine with only legal moves', () => {
    const totals = new Map<ActionType, number>()
    for (const [players, seed] of [[2, 1], [3, 2], [6, 3]] as const) {
      const { state, seen } = playGame(players, seed)
      expect(state.status, `${players}-player game ${seed} did not finish`).toBe('finished')
      expect(state.finishPlacements).toHaveLength(players)
      for (const [a, n] of seen) totals.set(a, (totals.get(a) ?? 0) + n)
    }
    // They play poker, not check-call: every kind of move shows up.
    for (const action of ['fold', 'check', 'call', 'allin'] as const) expect(totals.get(action) ?? 0).toBeGreaterThan(0)
    expect((totals.get('bet') ?? 0) + (totals.get('raise') ?? 0)).toBeGreaterThan(20)
  }, 60_000)

  it('rates hands the way a player would', () => {
    const rand = seeded(9)
    expect(estimateEquity(['Ah', 'Ad'], [], 1, rand, 400)).toBeGreaterThan(0.75)
    expect(estimateEquity(['7c', '2d'], [], 1, rand, 400)).toBeLessThan(0.42)
    expect(estimateEquity(['Ah', 'Kh'], ['Qh', 'Jh', 'Th'], 3, rand, 50)).toBe(1)
  })

  it('folds junk to a big bet and raises the nuts', () => {
    const rand = seeded(11)
    /** bot1 holding `cards`, facing a raise to 600 from the first player to act. */
    const facingRaise = (cards: string[]) => {
      const state = createTable(config(2), 0)
      const raiser = state.actingUserId!
      const hero = raiser === 'bot0' ? 'bot1' : 'bot0'
      state.players.find(p => p.userId === hero)!.holeCards = cards
      const call = getViewFor(state, raiser).legalActions.find(a => a.action === 'call')!.minAmount!
      const r = applyAction(state, { userId: raiser, action: 'raise', amount: call + 580 }, 1)
      if (!r.ok) throw new Error(r.reason)
      return getViewFor(r.state, hero)
    }
    const aceActions = new Set<string>()
    let folds = 0
    for (let i = 0; i < 20; i++) {
      aceActions.add(chooseBotAction(facingRaise(['Ah', 'Ad']), BOT_STYLES.shark, rand)!.action)
      if (chooseBotAction(facingRaise(['7c', '2d']), BOT_STYLES.rock, rand)!.action === 'fold') folds++
    }
    expect(aceActions.has('fold')).toBe(false)
    expect([...aceActions].some(a => a === 'raise' || a === 'allin')).toBe(true)
    expect(folds).toBeGreaterThanOrEqual(18)
  })

  it('never acts out of turn', () => {
    const state = createTable(config(3), 0)
    const waiting = state.players.find(p => p.userId !== state.actingUserId)!.userId
    expect(chooseBotAction(getViewFor(state, waiting), BOT_STYLES.shark, seeded(1))).toBeNull()
  })
})
