import { describe, it, expect } from 'vitest'
import { createTable, tick, applyAction, markPresent, getViewFor, SIT_OUT_AFTER, LAST_PLAYER_WINS_AFTER_MS } from '../src/index.js'
import type { TableState } from '../src/index.js'

const TIMEOUT = 10_000
const blinds = [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }]

function table(players: number): TableState {
  return createTable({
    sngId: 't', buttonSeat: 0, turnTimeoutMs: TIMEOUT, blindStructure: blinds,
    seats: Array.from({ length: players }, (_, i) => ({ seatIndex: i, userId: `p${i}`, startingChips: 1500 })),
  }, 0)
}

/** Advance the clock one second at a time until `done` or the limit. */
function run(state: TableState, done: (s: TableState) => boolean, limitMs = 3_600_000, act?: (s: TableState, now: number) => TableState, isAway?: (userId: string) => boolean) {
  let s = state
  let now = 0
  while (now < limitMs && !done(s)) {
    now += 1000
    s = tick(s, now, isAway)
    if (act) s = act(s, now)
  }
  return { s, now }
}

const missed = (s: TableState, userId: string) => s.players.find(p => p.userId === userId)!.missedTurns ?? 0

describe('sitting out', () => {
  it('labels a deadline action separately from a manual fold', () => {
    const start = table(2)
    const userId = start.actingUserId!
    const expired = tick(start, start.actingDeadline!)
    expect(expired.events.slice(start.events.length).find((event) => event.type === 'action')?.payload)
      .toEqual({ action: 'fold', automatic: 'timeout' })
    const manual = applyAction(start, { userId, action: 'fold' }, 1)
    expect(manual.ok && manual.state.events.slice(start.events.length).find((event) => event.type === 'action')?.payload)
      .toEqual({ action: 'fold' })
  })

  it('ends a table where nobody is playing, ranked by chips', () => {
    const { s, now } = run(table(3), (x) => x.status === 'finished')
    expect(s.status).toBe('finished')
    expect(now).toBeLessThan(10 * 60_000)
    const places = s.finishPlacements.map(p => p.place).sort()
    expect(places).toEqual([1, 2, 3])
    const byPlace = [...s.finishPlacements].sort((a, b) => a.place - b.place)
      .map(p => s.players.find(q => q.userId === p.userId)!)
    // Ranking follows chip count at the end, best first (stacks are kept).
    expect(byPlace.map(p => p.stack)).toEqual([...byPlace.map(p => p.stack)].sort((a, b) => b - a))
  })

  it(`sits a player out after ${SIT_OUT_AFTER} missed turns and then plays their turns instantly`, () => {
    const { s } = run(table(2), (x) => missed(x, 'p0') >= SIT_OUT_AFTER || missed(x, 'p1') >= SIT_OUT_AFTER)
    const out = missed(s, 'p0') >= SIT_OUT_AFTER ? 'p0' : 'p1'
    expect(getViewFor(s, out).sittingOut).toBe(true)

    // Wait until it's their turn, then one tick (far less than the turn timer) plays it.
    let state = s
    let now = 0
    while (state.actingUserId !== out && state.status !== 'finished') { now += 1000; state = tick(state, now) }
    if (state.status === 'finished') return
    const hand = state.handNumber
    const street = state.street
    const after = tick(state, now + 1)
    expect(after.events.slice(state.events.length).find((event) => event.type === 'action')?.payload.automatic)
      .toBe('sitting_out')
    expect(after.actingUserId !== out || after.handNumber !== hand || after.street !== street).toBe(true)
  })

  it('sits a player with no connection out at their first timeout', () => {
    const { s } = run(table(2), (x) => missed(x, 'p0') >= 1 || missed(x, 'p1') >= 1, undefined, undefined, () => true)
    const out = missed(s, 'p0') >= 1 ? 'p0' : 'p1'
    expect(missed(s, out)).toBe(SIT_OUT_AFTER)
    expect(getViewFor(s, out).sittingOut).toBe(true)
  })

  it('ends a table of players with no connection in under half the time', () => {
    const connected = run(table(6), (x) => x.status === 'finished').now
    const away = run(table(6), (x) => x.status === 'finished', undefined, undefined, () => true).now
    expect(away).toBeLessThan(connected / 2)
  })

  it('brings a player back when they act or reconnect', () => {
    let { s } = run(table(2), (x) => missed(x, 'p0') >= 1)
    expect(markPresent(s, 'p0').players.find(p => p.userId === 'p0')!.missedTurns).toBe(0)

    // Acting on their own turn also resets the count.
    let now = 0
    while (s.actingUserId !== 'p0') { now += 1000; s = tick(s, now) }
    const legal = getViewFor(s, 'p0').legalActions
    const action = legal.find(a => a.action === 'call') ?? legal.find(a => a.action === 'check')!
    const result = applyAction(s, { userId: 'p0', action: action.action }, now)
    expect(result.ok).toBe(true)
    if (result.ok) expect(missed(result.state, 'p0')).toBe(0)
  })

  it('keeps playing while anyone at the table is still playing', () => {
    // p0 is present: it calls or checks whenever it's its turn.
    const present = (s: TableState, now: number) => {
      if (s.actingUserId !== 'p0' || s.status === 'finished') return s
      const legal = getViewFor(s, 'p0').legalActions
      const pick = legal.find(a => a.action === 'check') ?? legal.find(a => a.action === 'call')
      if (!pick) return s
      const r = applyAction(s, { userId: 'p0', action: pick.action }, now)
      return r.ok ? r.state : s
    }
    const { s } = run(table(2), (x) => x.status === 'finished', 5 * 60_000, present)
    // Never ended by "everyone away": either still running or won at the table.
    const awayEnd = s.events.some(e => e.type === 'table_finished' && e.payload.reason === 'everyone_away')
    expect(awayEnd).toBe(false)
    expect(missed(s, 'p0')).toBe(0)
  })

  describe('the last player still here', () => {
    // p0 is present and only checks or folds, so it never wins chips on its own.
    const passive = (s: TableState, now: number) => {
      if (s.actingUserId !== 'p0' || s.status === 'finished') return s
      const legal = getViewFor(s, 'p0').legalActions
      const pick = legal.find(a => a.action === 'check') ?? legal.find(a => a.action === 'fold')!
      const r = applyAction(s, { userId: 'p0', action: pick.action }, now)
      return r.ok ? r.state : s
    }
    const othersAway = (id: string) => id !== 'p0'

    // Or shoves every hand, which puts it all-in (0 chips behind) mid-hand.
    const shove = (s: TableState, now: number) => {
      if (s.actingUserId !== 'p0' || s.status === 'finished') return s
      const legal = getViewFor(s, 'p0').legalActions
      const pick = legal.find(a => a.action === 'allin') ?? legal.find(a => a.action === 'call') ?? legal.find(a => a.action === 'check')!
      const r = applyAction(s, { userId: 'p0', action: pick.action }, now)
      return r.ok ? r.state : s
    }

    it('wins on time even when going all-in every hand', () => {
      const { s, now } = run(table(4), (x) => x.status === 'finished', 60 * 60_000, shove, othersAway)
      expect(s.events.some(e => e.type === 'table_finished' && e.payload.reason === 'last_player')).toBe(true)
      expect(s.finishPlacements.find(p => p.place === 1)!.userId).toBe('p0')
      expect(now).toBeLessThan(LAST_PLAYER_WINS_AFTER_MS + 3 * 60_000)
    })

    it(`wins once everyone else has been away for ${LAST_PLAYER_WINS_AFTER_MS / 60_000} minutes, whatever the chips`, () => {
      // A short stack: whoever ends by chips, p0 would not be first.
      const start = table(4)
      const shortPlayers = start.players.map(p => p.userId === 'p0' ? { ...p, stack: 300 } : p)
      const short = { ...start, players: shortPlayers, initialChipTotal: shortPlayers.reduce((sum, p) => sum + p.stack + p.totalInvested, 0) }
      const { s, now } = run(short, (x) => x.status === 'finished', 60 * 60_000, passive, othersAway)
      expect(s.status).toBe('finished')
      expect(s.finishPlacements.find(p => p.place === 1)!.userId).toBe('p0')
      expect(s.events.some(e => e.type === 'table_finished' && e.payload.reason === 'last_player')).toBe(true)
      // Not before the wait, and not long after it.
      expect(now).toBeGreaterThanOrEqual(LAST_PLAYER_WINS_AFTER_MS)
      expect(now).toBeLessThan(LAST_PLAYER_WINS_AFTER_MS + 3 * 60_000)
    })

    it('stops the clock when someone comes back', () => {
      const { s, now } = run(table(3), (x) => x.aloneSince != null, 30 * 60_000, passive, othersAway)
      expect(s.status).toBe('running')
      const back = tick(markPresent(s, 'p1'), now + 1000, othersAway)
      expect(back.aloneSince).toBeNull()
    })
  })
})
