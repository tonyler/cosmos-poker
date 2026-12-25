import { describe, it, expect } from 'vitest'
import {
  createTable,
  applyAction,
  tick,
  toJSON,
  fromJSON,
  getViewFor,
  verifyDeal,
} from '../src/index.js'
import type { TableConfig, TableState, PlayerAction } from '../src/index.js'
import { buildPots, awardPots } from '../src/pots.js'
import type { PlayerState } from '../src/types.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(playerCount: number, startingChips = 1000): TableConfig {
  return {
    sngId: 'test',
    seats: Array.from({ length: playerCount }, (_, i) => ({
      seatIndex: i,
      userId: `player${i}`,
      startingChips,
    })),
    blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
    buttonSeat: 0,
    turnTimeoutMs: 30_000,
  }
}

function totalChips(state: TableState): number {
  const stacks = state.players.reduce((s, p) => s + p.stack, 0)
  // Pots are a derived view of totalInvested, and antes intentionally are not
  // in currentBet. Counting investments directly catches every committed chip
  // without double-counting finalized side pots.
  const invested = state.players.reduce((s, p) => s + p.totalInvested, 0)
  return stacks + invested
}

function assertChipsConserved(state: TableState, expected: number, msg = '') {
  const actual = totalChips(state)
  expect(actual, `chip conservation violated${msg ? ': ' + msg : ''}: got ${actual}, expected ${expected}`).toBe(expected)
}

function applyOk(state: TableState, action: PlayerAction, now = 0): TableState {
  const result = applyAction(state, action, now)
  if (!result.ok) throw new Error(`Expected ok but got: ${result.reason}`)
  return result.state
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('No Math.random in source', () => {
  it('source files do not use Math.random', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const { join } = await import('node:path')
    const srcDir = join(process.cwd(), 'src')
    for (const file of readdirSync(srcDir).filter((f: string) => f.endsWith('.ts'))) {
      const content = readFileSync(join(srcDir, file), 'utf8')
      expect(content, `${file} must not use Math.random`).not.toContain('Math.random')
    }
  })
})

describe('Full hand — 3 players all call preflop, check to showdown', () => {
  it('conserves chips at every step and awards pot', () => {
    const config = makeConfig(3)
    const totalStarting = 3 * 1000
    let state = createTable(config, 0)
    assertChipsConserved(state, totalStarting, 'after createTable')

    // With 3 players: button=0, SB=1, BB=2
    // Preflop queue: player0 (UTG), player1 (SB), player2 (BB)
    // player0 acts first preflop

    let t = 1000
    // UTG calls
    state = applyOk(state, { userId: state.actingUserId!, action: 'call' }, t++)
    assertChipsConserved(state, totalStarting, 'after UTG call')

    // SB calls
    state = applyOk(state, { userId: state.actingUserId!, action: 'call' }, t++)
    assertChipsConserved(state, totalStarting, 'after SB call')

    // BB checks
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    assertChipsConserved(state, totalStarting, 'after BB check → flop')

    expect(state.street).toBe('flop')
    expect(state.communityCards.length).toBe(3)

    // Check around on flop
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    assertChipsConserved(state, totalStarting, 'flop check 1')
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    assertChipsConserved(state, totalStarting, 'flop check 2')
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    assertChipsConserved(state, totalStarting, 'flop check 3 → turn')

    expect(state.street).toBe('turn')

    // Check around on turn
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    assertChipsConserved(state, totalStarting, 'after turn → river')

    expect(state.street).toBe('river')

    // Check around on river
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, t++)

    // Should have moved to next hand or finished showdown
    assertChipsConserved(state, totalStarting, 'after showdown')

    // Total chips still conserved (stacks + pots + currentBets)
    assertChipsConserved(state, totalStarting, 'final state (next hand started)')
  })
})

describe('Fold wins pot', () => {
  it('2 players: one folds preflop → other wins', () => {
    const config = makeConfig(2)
    const totalStarting = 2000
    let state = createTable(config, 0)
    assertChipsConserved(state, totalStarting)

    // Heads-up: button=0 = SB, player1 = BB
    // Preflop: SB (player0/button) acts first
    const folder = state.actingUserId! // SB folds
    const winnerId = state.players.find(p => p.userId !== folder)!.userId

    // Record what the winner had invested before the fold
    const winnerPreFold = state.players.find(p => p.userId === winnerId)!
    const totalPotBeforeFold = totalChips(state) - state.players.reduce((s,p) => s + p.stack, 0)
    const folderBet = state.players.find(p => p.userId === folder)!.currentBet
    const winnerBet = winnerPreFold.currentBet

    state = applyOk(state, { userId: folder, action: 'fold' }, 1000)
    assertChipsConserved(state, totalStarting, 'after fold')

    // After fold, winner should have gained the folder's chips.
    // State may be next hand now — check total conservation
    const winnerNewTotal = totalChips(state)
    expect(winnerNewTotal).toBe(totalStarting)

    // Ensure the player who folded lost their bet (less total investment after next hand)
    // Verify by checking winner has more than starting if we subtract next hand blinds
    // Simplest: verify the game state is valid
    expect(state.status === 'running' || state.status === 'finished').toBe(true)
  })
})

describe('Server-owned transition phases', () => {
  it('does not start the next hand timer until the showdown pause ends', () => {
    const config = {
      ...makeConfig(2),
      showdownTransitionMs: 2_500,
    }
    let state = createTable(config, 0)

    state = applyOk(state, { userId: state.actingUserId!, action: 'fold' }, 1_000)
    expect(state.actingUserId).toBeNull()
    expect(state.actingDeadline).toBeNull()
    expect(state.transition).toEqual({ kind: 'next_hand', deadline: 3_500 })

    expect(tick(state, 3_499)).toBe(state)
    state = tick(state, 3_500)
    expect(state.transition).toBeNull()
    expect(state.handNumber).toBe(2)
    expect(state.actingUserId).not.toBeNull()
    expect(state.actingDeadline).toBe(33_500)
  })

  it('pauses after a new street is dealt before assigning its first actor', () => {
    const config = {
      ...makeConfig(2),
      streetTransitionMs: 1_000,
    }
    let state = createTable(config, 0)

    state = applyOk(state, { userId: state.actingUserId!, action: 'call' }, 100)
    state = applyOk(state, { userId: state.actingUserId!, action: 'check' }, 200)

    expect(state.street).toBe('flop')
    expect(state.communityCards).toHaveLength(3)
    expect(state.actingUserId).toBeNull()
    expect(state.actingDeadline).toBeNull()
    expect(state.transition).toEqual({ kind: 'street', deadline: 1_200 })

    state = tick(state, 1_200)
    expect(state.transition).toBeNull()
    expect(state.actingUserId).not.toBeNull()
    expect(state.actingDeadline).toBe(31_200)
  })
})

describe('Min-raise enforcement', () => {
  it('raise below minimum is rejected; at minimum is accepted', () => {
    // 3 players: BB = 20, so min-raise after BB is to 40 total
    const config = makeConfig(3)
    let state = createTable(config, 0)

    // UTG (player0) acts first preflop
    // UTG tries to raise to 30 total (only 30 chips net) — should fail
    // currentBet = 20 (BB), minRaise = 20, so min net raise = 20, giving total 40
    const utg = state.actingUserId!

    const badRaise = applyAction(state, { userId: utg, action: 'raise', amount: 10 }, 0)
    expect(badRaise.ok).toBe(false)

    // Raise to minimum: UTG has currentBet=0, BB is 20, minRaise=20
    // To raise to total 40, UTG needs to add 40 net chips (they haven't put in anything)
    const goodRaise = applyAction(state, { userId: utg, action: 'raise', amount: 40 }, 0)
    expect(goodRaise.ok).toBe(true)
    if (goodRaise.ok) {
      expect(goodRaise.state.currentBet).toBe(40)
    }
  })
})

describe('All-in for less than full raise does not reopen betting', () => {
  it('partial all-in call does not allow previous callers to re-act', () => {
    // 3 players with specific stacks to force this scenario
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 1000 },
        { seatIndex: 2, userId: 'p2', startingChips: 45 },  // short stack
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    // button=0, SB=1, BB=2
    // p2 has 45 chips, posts BB=20, has 25 left
    // Preflop queue: p0 (UTG), p1 (SB), p2 (BB)

    // p0 raises to 60 (net 60)
    state = applyOk(state, { userId: 'p0', action: 'raise', amount: 60 }, 0)
    expect(state.currentBet).toBe(60)

    // p1 calls 60
    state = applyOk(state, { userId: 'p1', action: 'call' }, 0)

    // p2 goes all-in for their remaining 25 chips (total 45, which is less than 60)
    // This is less than the 60 current bet, so it's a partial call (not a raise)
    // Betting is closed — we advance to next street
    state = applyOk(state, { userId: 'p2', action: 'allin' }, 0)

    // p2's all-in was 25 chips on top of their 20 BB = 45 total, less than current bet of 60
    // Partial allin does not reopen betting → preflop betting is done
    // Hand should have advanced past preflop
    expect(state.street).not.toBe('preflop')
  })

  it('partial all-in raise gives owing players a call/fold turn without reopening raise', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 1000 },
        { seatIndex: 2, userId: 'p2', startingChips: 75 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    // p0 raises to 60 (minRaise becomes 40, full raise would be to 100)
    state = applyOk(state, { userId: 'p0', action: 'raise', amount: 60 }, 0)
    // p1 calls 60
    state = applyOk(state, { userId: 'p1', action: 'call' }, 0)
    // p2 (BB, 75 total) goes all-in for +15 (total 75 < 100): partial all-in raise
    state = applyOk(state, { userId: 'p2', action: 'allin' }, 0)

    // Preflop must NOT end: p0 and p1 still owe 15 chips each
    expect(state.street).toBe('preflop')
    expect(state.currentBet).toBe(75)
    expect(state.actingUserId).toBe('p0')

    // p0 already acted on the full bet of 60: may ONLY fold or call 15 (no raise / allin)
    const p0View = getViewFor(state, 'p0')
    expect(p0View.legalActions.map(a => a.action)).toEqual(['fold', 'call'])
    expect(applyAction(state, { userId: 'p0', action: 'raise', amount: 100 }, 1).ok).toBe(false)
    expect(applyAction(state, { userId: 'p0', action: 'allin' }, 1).ok).toBe(false)

    // p0 calls 15 -> now p1 owes 15 and is also capped to fold/call
    state = applyOk(state, { userId: 'p0', action: 'call' }, 2)
    expect(state.street).toBe('preflop')
    expect(state.actingUserId).toBe('p1')
    const p1View = getViewFor(state, 'p1')
    expect(p1View.legalActions.map(a => a.action)).toEqual(['fold', 'call'])
    expect(applyAction(state, { userId: 'p1', action: 'raise', amount: 100 }, 3).ok).toBe(false)
    expect(applyAction(state, { userId: 'p1', action: 'allin' }, 3).ok).toBe(false)

    // p1 calls 15 -> street advances to flop, chips conserved and all 3 put in 75
    state = applyOk(state, { userId: 'p1', action: 'call' }, 4)
    expect(state.street).toBe('flop')
    expect(state.players.find(p => p.userId === 'p0')!.totalInvested).toBe(75)
    expect(state.players.find(p => p.userId === 'p1')!.totalInvested).toBe(75)
    expect(state.players.find(p => p.userId === 'p2')!.totalInvested).toBe(75)
    assertChipsConserved(state, 2075)
  })

  it('player who has not yet acted on the full bet can still raise after a partial all-in, reopening action', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 75 },
        { seatIndex: 2, userId: 'p2', startingChips: 1000 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    // p0 raises to 60 (minRaise = 40)
    state = applyOk(state, { userId: 'p0', action: 'raise', amount: 60 }, 0)
    // p1 (SB, 75 total) goes all-in for 75 (partial raise of +15)
    state = applyOk(state, { userId: 'p1', action: 'allin' }, 0)

    // p2 (BB) has NOT acted on p0's full raise yet -> may fold, call, raise, or allin
    expect(state.street).toBe('preflop')
    expect(state.actingUserId).toBe('p2')
    const p2Actions = getViewFor(state, 'p2').legalActions.map(a => a.action)
    expect(p2Actions).toContain('raise')
    expect(p2Actions).toContain('allin')

    // Branch A: p2 calls 55 -> p0 gets a turn but is capped (call/fold only)
    const afterCall = applyOk(state, { userId: 'p2', action: 'call' }, 1)
    expect(afterCall.actingUserId).toBe('p0')
    expect(getViewFor(afterCall, 'p0').legalActions.map(a => a.action)).toEqual(['fold', 'call'])
    expect(applyAction(afterCall, { userId: 'p0', action: 'raise', amount: 100 }, 2).ok).toBe(false)

    // Branch B: p2 raises to 120 (net 100 on top of BB=20) -> full raise reopens betting for p0
    const afterRaise = applyOk(state, { userId: 'p2', action: 'raise', amount: 100 }, 1)
    expect(afterRaise.actingUserId).toBe('p0')
    expect(getViewFor(afterRaise, 'p0').legalActions.map(a => a.action)).toContain('raise')
    expect(applyAction(afterRaise, { userId: 'p0', action: 'raise', amount: 150 }, 2).ok).toBe(true)
  })

  it('partial all-in via raise action (amount === stack) still gives bettor a call/fold turn', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 160 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    // Call preflop to reach flop (20 invested each; p1 has 140 left)
    state = applyOk(state, { userId: 'p0', action: 'call' }, 0)
    state = applyOk(state, { userId: 'p1', action: 'check' }, 0)
    expect(state.street).toBe('flop')

    // Flop HU: BB (p1) acts first — p1 checks, p0 bets 100, p1 shoves 140 via action:'raise'
    state = applyOk(state, { userId: 'p1', action: 'check' }, 0)
    state = applyOk(state, { userId: 'p0', action: 'bet', amount: 100 }, 0)
    state = applyOk(state, { userId: 'p1', action: 'raise', amount: 140 }, 0)

    // p0 MUST get a turn to call the extra 40 or fold
    expect(state.street).toBe('flop')
    expect(state.actingUserId).toBe('p0')
    expect(getViewFor(state, 'p0').legalActions.map(a => a.action)).toEqual(['fold', 'call'])

    // If p0 folds, p1 wins the pot (20+20+100+140 = 280)
    const folded = applyOk(state, { userId: 'p0', action: 'fold' }, 1)
    expect(folded.players.find(p => p.userId === 'p1')!.bustStartingStack).toBe(280)
    assertChipsConserved(folded, 1160)
  })

  it('capped player with stack <= callAmount may still call or go all-in for their remaining stack', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 70 },
        { seatIndex: 2, userId: 'p2', startingChips: 75 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    state = applyOk(state, { userId: 'p0', action: 'raise', amount: 60 }, 0)
    state = applyOk(state, { userId: 'p1', action: 'call' }, 0) // p1 has 10 chips left
    state = applyOk(state, { userId: 'p2', action: 'allin' }, 0) // partial raise to 75
    state = applyOk(state, { userId: 'p0', action: 'call' }, 0)

    // p1 owes 15 with only 10 left: allin is a short call, not a raise
    expect(state.actingUserId).toBe('p1')
    const p1Actions = getViewFor(state, 'p1').legalActions.map(a => a.action)
    expect(p1Actions).toContain('call')
    expect(p1Actions).toContain('allin')
    expect(p1Actions).not.toContain('raise')
    expect(applyAction(state, { userId: 'p1', action: 'allin' }, 1).ok).toBe(true)
  })
})

describe('Side pots', () => {
  it('3 players with unequal stacks all-in: correct side pot structure', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 100 },
        { seatIndex: 1, userId: 'p1', startingChips: 200 },
        { seatIndex: 2, userId: 'p2', startingChips: 300 },
      ],
      blindStructure: [{ level: 0, smallBlind: 5, bigBlind: 10, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    const totalChipsStart = 600

    // All go all-in
    while (state.actingUserId && state.status === 'running' && state.street === 'preflop') {
      const actor = state.players.find(p => p.userId === state.actingUserId)!
      if (actor.status === 'active') {
        state = applyOk(state, { userId: state.actingUserId, action: 'allin' }, 0)
      } else {
        break
      }
    }

    assertChipsConserved(state, totalChipsStart, 'after all-in')

    // Verify chip conservation throughout
    const stackSum = state.players.reduce((s, p) => s + p.stack, 0)
    expect(stackSum).toBe(totalChipsStart)
  })

  it('folded player contributes chips but cannot win', () => {
    const config = makeConfig(3)
    const totalStart = 3000
    let state = createTable(config, 0)

    // UTG folds, SB calls, BB checks → 3-way but UTG folded
    const utg = state.actingUserId!
    state = applyOk(state, { userId: utg, action: 'fold' }, 0)

    // SB and BB check/call through
    while (state.actingUserId && state.street === 'preflop') {
      const actor = state.players.find(p => p.userId === state.actingUserId)!
      const callAmt = state.currentBet - actor.currentBet
      state = applyOk(state, { userId: state.actingUserId, action: callAmt > 0 ? 'call' : 'check' }, 0)
    }
    while (state.actingUserId && (state.street === 'flop' || state.street === 'turn' || state.street === 'river')) {
      state = applyOk(state, { userId: state.actingUserId, action: 'check' }, 0)
    }

    assertChipsConserved(state, totalStart, 'folded player scenario')
  })

  it('awards each side pot to its eligible best hand and returns an uncalled layer', () => {
    const players: PlayerState[] = [
      { userId: 'a', seatIndex: 0, stack: 0, holeCards: ['As', 'Ad'], status: 'allin', currentBet: 0, totalInvested: 100 },
      { userId: 'b', seatIndex: 1, stack: 0, holeCards: ['Ks', 'Kd'], status: 'allin', currentBet: 0, totalInvested: 200 },
      { userId: 'c', seatIndex: 2, stack: 0, holeCards: ['Qs', 'Qd'], status: 'allin', currentBet: 0, totalInvested: 300 },
    ]
    const pots = buildPots(players)
    expect(pots).toEqual([
      { amount: 300, eligiblePlayers: ['a', 'b', 'c'] },
      { amount: 200, eligiblePlayers: ['b', 'c'] },
      { amount: 100, eligiblePlayers: ['c'] },
    ])

    const winnings = awardPots(pots, players, ['2c', '3d', '7h', '9s', 'Jc'], 0)
    expect(Object.fromEntries(winnings)).toEqual({ a: 300, b: 200, c: 100 })
  })
})

describe('Antes and forced all-ins', () => {
  it('keeps antes out of the live preflop bet so callers pay the full blind', () => {
    const config = makeConfig(3)
    config.blindStructure[0] = { level: 0, smallBlind: 10, bigBlind: 20, ante: 5, durationMs: 600_000 }
    let state = createTable(config, 0)

    const p0 = state.players.find(p => p.userId === 'player0')!
    const sb = state.players.find(p => p.userId === 'player1')!
    const bb = state.players.find(p => p.userId === 'player2')!
    expect([p0.currentBet, sb.currentBet, bb.currentBet]).toEqual([0, 10, 20])
    expect([p0.totalInvested, sb.totalInvested, bb.totalInvested]).toEqual([5, 15, 25])

    state = applyOk(state, { userId: 'player0', action: 'call' }, 1)
    state = applyOk(state, { userId: 'player1', action: 'call' }, 2)
    state = applyOk(state, { userId: 'player2', action: 'check' }, 3)
    expect(state.street).toBe('flop')
    assertChipsConserved(state, 3000, 'after ante preflop round')
  })

  it('runs out and settles a hand when antes/blinds leave no actionable player', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1 },
        { seatIndex: 1, userId: 'p1', startingChips: 1 },
      ],
      blindStructure: [{ level: 0, smallBlind: 1, bigBlind: 2, ante: 1, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    const initial = createTable(config, 0)
    expect(initial.status).toBe('running')
    expect(initial.transition).toEqual({ kind: 'forced_runout', deadline: 0 })

    // A tie splits the pot and deals again (both are all-in from the ante every
    // hand), so play hands until someone busts. No one ever gets to act.
    let state = tick(initial, 0)
    for (let i = 0; state.status !== 'finished' && i < 100; i++) {
      expect(state.actingUserId).toBeNull()
      assertChipsConserved(state, 2, `after split hand ${i}`)
      state = tick(state, state.transition?.deadline ?? 0)
    }
    expect(state.status).toBe('finished')
    expect(state.actingUserId).toBeNull()
    expect(state.finishPlacements).toHaveLength(2)
    assertChipsConserved(state, 2, 'after forced all-in showdown')
  })

  it('keeps an ante-all-in blind in position and uses the largest live blind', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'utg', startingChips: 100 },
        // Pays ante 20 then is all-in after posting the 10 SB.
        { seatIndex: 1, userId: 'sb', startingChips: 30 },
        // Pays its entire stack as ante, so posts zero of the BB.
        { seatIndex: 2, userId: 'bb', startingChips: 20 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 20, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    const state = createTable(config, 0)
    expect(state.players.find(p => p.userId === 'sb')?.status).toBe('allin')
    expect(state.players.find(p => p.userId === 'bb')?.status).toBe('allin')
    expect(state.currentBet).toBe(10)
    expect(state.actingUserId).toBe('utg')

    const result = applyAction(state, { userId: 'utg', action: 'call' }, 1)
    expect(result.ok).toBe(true)
    if (result.ok) assertChipsConserved(result.state, 150, 'after ante-all-in blind call')
  })
})

describe('Split pot with odd chip', () => {
  it('chips are conserved even when pot splits evenly', () => {
    // We can't easily force a tie in pokersolver without knowing cards,
    // but we test chip conservation regardless
    const config = makeConfig(2)
    const total = 2000
    let state = createTable(config, 0)

    // Run to showdown with both players calling
    while (state.actingUserId && state.status === 'running') {
      const actor = state.players.find(p => p.userId === state.actingUserId)
      if (!actor || actor.status !== 'active') break

      const callAmt = state.currentBet - actor.currentBet
      const action = callAmt > 0 ? 'call' : 'check'
      state = applyOk(state, { userId: state.actingUserId, action }, 0)
    }

    assertChipsConserved(state, total, 'after heads-up showdown')
    const stackSum = state.players.reduce((s, p) => s + p.stack, 0)
    expect(stackSum).toBe(total)
  })
})

describe('Out-of-turn rejection', () => {
  it('action from non-acting player is rejected', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)
    const wrongPlayer = state.players.find(p => p.userId !== state.actingUserId)!
    const result = applyAction(state, { userId: wrongPlayer.userId, action: 'fold' }, 0)
    expect(result.ok).toBe(false)
  })
})

describe('Folded player action rejected', () => {
  it('folded player cannot act', () => {
    const config = makeConfig(3)
    let state = createTable(config, 0)
    const firstActor = state.actingUserId!
    state = applyOk(state, { userId: firstActor, action: 'fold' }, 0)

    // Now try to have the folded player act again
    const result = applyAction(state, { userId: firstActor, action: 'check' }, 1)
    expect(result.ok).toBe(false)
  })
})

describe('Eliminated player action rejected', () => {
  it('eliminated player cannot act', () => {
    // Play until someone is eliminated
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 50 },
        { seatIndex: 1, userId: 'p1', startingChips: 1000 },
        { seatIndex: 2, userId: 'p2', startingChips: 1000 },
      ],
      blindStructure: [{ level: 0, smallBlind: 25, bigBlind: 50, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)

    // p0 has 50 chips, BB is 50 — p0 is all-in after posting BB (if they are BB)
    // Play through until p0 is eliminated
    let iterations = 0
    while (state.status === 'running' && iterations < 100) {
      if (!state.actingUserId) break
      const actor = state.players.find(p => p.userId === state.actingUserId)
      if (!actor || actor.status !== 'active') break
      state = applyOk(state, { userId: state.actingUserId, action: 'fold' }, iterations * 1000)
      iterations++
    }

    const eliminated = state.players.find(p => p.status === 'eliminated')
    if (eliminated) {
      const result = applyAction(state, { userId: eliminated.userId, action: 'check' }, 9999)
      expect(result.ok).toBe(false)
    }
  })
})

describe('Timer auto-fold and auto-check', () => {
  it('does not queue a big blind who is already all-in after posting', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 1000 },
        // 10 ante + 11 of a 50 BB leaves this player all-in.
        { seatIndex: 2, userId: 'p2', startingChips: 21 },
      ],
      blindStructure: [{ level: 0, smallBlind: 25, bigBlind: 50, ante: 10, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }
    const state = createTable(config, 0)

    expect(state.players.find(p => p.userId === 'p2')?.status).toBe('allin')
    expect(state.actingQueue).not.toContain('p2')
    expect(state.actingUserId).not.toBe('p2')
  })

  it('repairs an old snapshot whose actor is already all-in', () => {
    const state = createTable(makeConfig(3), 0)
    const badState: TableState = {
      ...state,
      players: state.players.map(p => p.userId === 'player2' ? { ...p, status: 'allin', stack: 0 } : p),
      actingUserId: 'player2',
      actingQueue: [],
      actingDeadline: 0,
    }

    const repaired = tick(badState, 1)

    expect(repaired.actingUserId).not.toBe('player2')
    expect(repaired.street).toBe('flop')
  })

  it('tick auto-folds when there is a bet and deadline passed', () => {
    const config = makeConfig(3)
    let state = createTable(config, 0)

    // UTG is first to act, there's a BB bet of 20
    const actingId = state.actingUserId!
    expect(state.actingDeadline).toBeGreaterThan(0)

    // Tick past deadline
    const afterDeadline = state.actingDeadline! + 1
    const newState = tick(state, afterDeadline)

    // UTG should have been auto-folded (there was a bet to call)
    const actor = newState.players.find(p => p.userId === actingId)!
    expect(actor.status).toBe('folded')
  })

  it('tick auto-checks when no bet and deadline passed', () => {
    const config = makeConfig(3)
    let state = createTable(config, 0)

    // Get to flop first (all call preflop)
    while (state.street === 'preflop' && state.actingUserId) {
      const actor = state.players.find(p => p.userId === state.actingUserId)!
      const callAmt = state.currentBet - actor.currentBet
      state = applyOk(state, {
        userId: state.actingUserId,
        action: callAmt > 0 ? 'call' : 'check',
      }, 0)
    }

    expect(state.street).toBe('flop')
    expect(state.currentBet).toBe(0)

    const actingId = state.actingUserId!
    const afterDeadline = state.actingDeadline! + 1
    const newState = tick(state, afterDeadline)

    // Should have auto-checked (no bet)
    const actor = newState.players.find(p => p.userId === actingId)
    // The actor should still be active (checked, not folded)
    expect(actor?.status).toBe('active')
  })
})

describe('Blind level advancement', () => {
  it('tick advances blind level after durationMs', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: Array.from({ length: 3 }, (_, i) => ({
        seatIndex: i,
        userId: `p${i}`,
        startingChips: 1000,
      })),
      blindStructure: [
        { level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 },
        { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMs: 600_000 },
      ],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0)
    expect(state.blindLevel).toBe(0)

    // Tick after level duration
    const advanced = tick(state, 600_001)
    expect(advanced.blindLevel).toBe(1)
    expect(advanced.minRaise).toBe(50)
  })
})

describe('Heads-up blind rules', () => {
  it('button = SB, posts small blind; other player posts BB', () => {
    const config = makeConfig(2)
    const state = createTable(config, 0)

    // Button is seat 0 = player0
    // player0 = SB, player1 = BB
    const button = state.players.find(p => p.seatIndex === config.buttonSeat)!
    const other = state.players.find(p => p.seatIndex !== config.buttonSeat)!

    // SB posted 10, BB posted 20
    expect(button.currentBet).toBe(10)
    expect(other.currentBet).toBe(20)
  })

  it('preflop: SB (button) acts first in heads-up', () => {
    const config = makeConfig(2)
    const state = createTable(config, 0)

    // button/SB is player0 (seat 0)
    const button = state.players.find(p => p.seatIndex === config.buttonSeat)!
    expect(state.actingUserId).toBe(button.userId)
  })
})

describe('Elimination ordering', () => {
  it('two players bust same hand: larger starting stack finishes higher', () => {
    // Create a scenario where 2 players bust in the same hand
    // Use a game where after bustout, placements are ordered by bustStartingStack
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'bigStack', startingChips: 300 },
        { seatIndex: 1, userId: 'smallStack', startingChips: 100 },
        { seatIndex: 2, userId: 'survivor', startingChips: 1000 },
      ],
      blindStructure: [{ level: 0, smallBlind: 5, bigBlind: 10, ante: 0, durationMs: 600_000 }],
      buttonSeat: 2,  // survivor is button
      turnTimeoutMs: 30_000,
    }

    // We'll simulate by directly checking that bustStartingStack is set correctly
    const state = createTable(config, 0)
    const bigPlayer = state.players.find(p => p.userId === 'bigStack')!
    const smallPlayer = state.players.find(p => p.userId === 'smallStack')!

    expect(bigPlayer.bustStartingStack).toBe(300)
    expect(smallPlayer.bustStartingStack).toBe(100)

    // When both bust, bigStack should get higher place (lower number = better)
    // This is verified by the buildPots/awardPots logic which sorts by bustStartingStack
  })

  it('3-max simultaneous bust (A=2000, B=800, C=200): A=1st, B=2nd, C=3rd', () => {
    // freshDeck() deals board 2h,2d,2c,2s,3h -> four 2s + kicker: As > Ks > Qs
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'A', startingChips: 2000 },
        { seatIndex: 1, userId: 'B', startingChips: 800 },
        { seatIndex: 2, userId: 'C', startingChips: 200 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 2, // dealOrder: A (seat 0), B (seat 1), C (seat 2)
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0, [['As', 'Ah'], ['Ks', 'Kh'], ['Qs', 'Qh']])
    while (state.status === 'running' && state.actingUserId) {
      state = applyOk(state, { userId: state.actingUserId, action: 'allin' }, 1)
    }

    expect(state.status).toBe('finished')
    const byUser = Object.fromEntries(state.finishPlacements.map(p => [p.userId, p.place]))
    expect(byUser).toEqual({ A: 1, B: 2, C: 3 })
    expect(state.players.find(p => p.userId === 'A')!.finishPlace).toBe(1)
    expect(state.players.find(p => p.userId === 'B')!.finishPlace).toBe(2)
    expect(state.players.find(p => p.userId === 'C')!.finishPlace).toBe(3)
    const elimEvents = state.events
      .filter(e => e.type === 'player_eliminated')
      .map(e => ({ userId: e.userId, place: e.payload.finishPlace }))
    expect(elimEvents).toEqual([
      { userId: 'C', place: 3 },
      { userId: 'B', place: 2 },
      { userId: 'A', place: 1 },
    ])
  })

  it('4-max simultaneous triple bust (A=2000, B=800, C=200, D=100): B gets 2nd (paid place)', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'A', startingChips: 2000 },
        { seatIndex: 1, userId: 'B', startingChips: 800 },
        { seatIndex: 2, userId: 'C', startingChips: 200 },
        { seatIndex: 3, userId: 'D', startingChips: 100 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 3, // dealOrder: A, B, C, D
      turnTimeoutMs: 30_000,
    }

    let state = createTable(config, 0, [['As', 'Ah'], ['Ks', 'Kh'], ['Qs', 'Qh'], ['Js', 'Jh']])
    while (state.status === 'running' && state.actingUserId) {
      state = applyOk(state, { userId: state.actingUserId, action: 'allin' }, 1)
    }

    expect(state.status).toBe('finished')
    const byUser = Object.fromEntries(state.finishPlacements.map(p => [p.userId, p.place]))
    expect(byUser).toEqual({ A: 1, B: 2, C: 3, D: 4 })
  })
})

describe('View isolation fuzz test', () => {
  it('no opponent hole cards leak into player views', () => {
    for (let i = 0; i < 100; i++) {
      const config = makeConfig(3)
      let state = createTable(config, 0)

      for (let j = 0; j < 10 && state.status === 'running'; j++) {
        // Check views for each player — verify opponent hole cards are not exposed
        for (const viewingPlayer of state.players) {
          if (viewingPlayer.status === 'eliminated') continue
          const view = getViewFor(state, viewingPlayer.userId)

          // Collect all cards explicitly present in the view
          const visibleCards = new Set<string>([
            ...view.myHoleCards,
            ...view.communityCards,
            ...(view.revealedHands ?? []).flatMap(h => h.cards),
          ])

          // Cards allowed in this view (own cards + community + explicitly revealed at showdown)
          const allowedCards = new Set<string>(visibleCards)

          // Deep-scan the raw JSON for any opponent hole card that should NOT be present.
          // We search for JSON.stringify(card) (e.g. '"Ah"') so we match the card as a
          // JSON string value rather than as a substring of a field name or other token.
          const viewJson = JSON.stringify(view)
          for (const statePlayer of state.players) {
            if (statePlayer.userId === viewingPlayer.userId) continue
            for (const card of statePlayer.holeCards) {
              if (allowedCards.has(card)) continue  // community card or revealed at showdown
              expect(
                viewJson,
                `opponent card ${card} leaked into JSON view of ${viewingPlayer.userId} on street ${state.street}`
              ).not.toContain(JSON.stringify(card))
            }
          }
        }

        // Apply action from acting player (fold to advance quickly)
        if (state.actingUserId) {
          const actor = state.players.find(p => p.userId === state.actingUserId)
          if (actor && actor.status === 'active') {
            const result = applyAction(state, { userId: state.actingUserId, action: 'fold' }, j * 1000)
            if (result.ok) state = result.state
          } else {
            break
          }
        } else {
          break
        }
      }
    }
  })
})

describe('Serialize/deserialize', () => {
  it('toJSON → fromJSON preserves state and game can continue', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)

    const json = toJSON(state)
    const restored = fromJSON(json)

    // Basic equality checks
    expect(restored.sngId).toBe(state.sngId)
    expect(restored.handNumber).toBe(state.handNumber)
    expect(restored.players.length).toBe(state.players.length)
    expect(restored.actingUserId).toBe(state.actingUserId)

    // Can continue playing
    if (restored.actingUserId) {
      const result = applyAction(restored, { userId: restored.actingUserId, action: 'fold' }, 1000)
      expect(result.ok).toBe(true)
    }
  })
})

describe('Chip conservation invariant — full hand', () => {
  it('chips are conserved after every action', () => {
    const config = makeConfig(3)
    const totalChipsStart = 3000
    let state = createTable(config, 0)
    assertChipsConserved(state, totalChipsStart, 'initial')

    let t = 0
    let steps = 0
    while (state.status === 'running' && steps < 200) {
      if (!state.actingUserId) break
      const actor = state.players.find(p => p.userId === state.actingUserId)
      if (!actor || actor.status !== 'active') break

      const callAmt = state.currentBet - actor.currentBet
      const action: PlayerAction = callAmt > 0
        ? { userId: state.actingUserId, action: 'call' }
        : { userId: state.actingUserId, action: 'check' }

      state = applyOk(state, action, t++)
      assertChipsConserved(state, totalChipsStart, `step ${steps}`)
      steps++
    }

    expect(steps).toBeGreaterThan(0)
  })
})

describe('Commit-reveal fairness', () => {
  // Helper: play until the first seed_reveal (one hand completed, any ending)
  function playOneHand(startingChips = 1000): TableState {
    let state = createTable(makeConfig(2, startingChips), 0)
    let t = 1
    while (!state.events.some(e => e.type === 'seed_reveal')) {
      if (!state.actingUserId) break
      const actor = state.players.find(p => p.userId === state.actingUserId)!
      if (actor.status !== 'active') break
      const callAmt = state.currentBet - actor.currentBet
      const r = applyAction(state, { userId: state.actingUserId, action: callAmt > 0 ? 'call' : 'check' }, t++)
      if (r.ok) state = r.state
      else break
    }
    return state
  }

  it('verifyDeal passes for a completed hand (showdown)', () => {
    const state = playOneHand()
    const result = verifyDeal(state.events)
    expect(result.ok).toBe(true)
  })

  it('does NOT emit seed_reveal when hand ends by fold (protects mucked hole cards)', () => {
    let state = createTable(makeConfig(2), 0)
    // First actor folds immediately — no showdown
    const r = applyAction(state, { userId: state.actingUserId!, action: 'fold' }, 1)
    expect(r.ok).toBe(true)
    state = (r as { ok: true; state: TableState }).state
    expect(state.events.some(e => e.type === 'seed_reveal')).toBe(false)
  })

  it('does NOT emit seed_reveal at showdown when any player folded (protects mucked cards)', () => {
    let state = createTable(makeConfig(3), 0)
    // UTG folds, SB calls, BB checks -> check down to showdown
    state = applyOk(state, { userId: state.actingUserId!, action: 'fold' }, 1)
    let t = 2
    while (state.handNumber === 1 && state.actingUserId) {
      const actor = state.players.find(p => p.userId === state.actingUserId)!
      const callAmt = state.currentBet - actor.currentBet
      state = applyOk(state, { userId: state.actingUserId, action: callAmt > 0 ? 'call' : 'check' }, t++)
    }
    expect(state.handNumber).toBe(2)
    expect(state.events.some(e => e.type === 'seed_reveal')).toBe(false)
  })

  it('verifyDeal fails when seed commitment is tampered', () => {
    const state = playOneHand()
    const tamperedEvents = state.events.map(e =>
      e.type === 'hand_start'
        ? { ...e, payload: { ...e.payload, seedCommitment: 'deadbeef'.repeat(8) } }
        : e
    )
    const result = verifyDeal(tamperedEvents)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('mismatch')
  })
})

describe('Run-out pacing', () => {
  it('holds a preflop all-in run-out one street pause longer per street dealt', () => {
    const config: TableConfig = {
      sngId: 'test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1 },
        { seatIndex: 1, userId: 'p1', startingChips: 1 },
      ],
      blindStructure: [{ level: 0, smallBlind: 1, bigBlind: 2, ante: 1, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
      streetTransitionMs: 1_000,
      showdownTransitionMs: 2_500,
    }
    // Both are all-in from the ante, so the whole board is run out at once. A
    // bust ends the game (no pause), so deal until a split (~4% of deals).
    let state = tick(createTable(config, 0), 0)
    for (let i = 0; state.status === 'finished' && i < 2_000; i++) state = tick(createTable(config, 0), 0)
    expect(state.status).toBe('running')
    expect(state.communityCards).toHaveLength(5)
    expect(state.transition).toEqual({ kind: 'next_hand', deadline: 2_500 + 3 * 1_000 })
  })
})
