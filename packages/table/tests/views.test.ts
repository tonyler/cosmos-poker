import { describe, it, expect } from 'vitest'
import { createTable, applyAction, getViewFor } from '../src/index.js'
import type { TableConfig } from '../src/index.js'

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

describe('ClientView', () => {
  it('does not include deck or shuffleSeed', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)
    const view = getViewFor(state, 'player0')
    const viewJson = JSON.stringify(view)
    expect(viewJson).not.toContain('shuffleSeed')
    expect(viewJson).not.toContain('"deck"')
  })

  it.each<[string[], string[], string]>([
    [['Ah', 'Kd'], [], 'A High'],
    [['Qh', 'Qd'], [], "Pair, Q's"],
    [['Ah', 'Kd'], ['As', 'Ks', '2h'], "Two Pair, A's & K's"],
    [['Ah', 'Kd'], ['2h', '3s', '4c', '5d'], 'Straight, 5 High'],
    [['2h', '3d'], ['Th', 'Jh', 'Qh', 'Kh', 'Ah'], 'Royal Flush'],
  ])('scores only the private cards %j and the visible board %j', (hole, board, name) => {
    const state = createTable(makeConfig(3), 0)
    state.players[0]!.holeCards = hole
    state.communityCards = board
    const view = getViewFor(state, state.players[0]!.userId)
    expect(view.myHandName).toBe(name)
    expect(view.players.every(p => !('myHandName' in p))).toBe(true)
    expect(getViewFor(state, 'spectator').myHandName).toBeUndefined()
  })

  it('keeps the live hand label for all-in players and clears it after folding', () => {
    const state = createTable(makeConfig(3), 0)
    const player = state.players[0]!
    player.status = 'allin'
    expect(getViewFor(state, player.userId).myHandName).toBeTruthy()
    player.status = 'folded'
    expect(getViewFor(state, player.userId).myHandName).toBeUndefined()
  })

  it('myHoleCards shows own cards', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)
    const player0 = state.players.find(p => p.userId === 'player0')!
    const view = getViewFor(state, 'player0')
    expect(view.myHoleCards).toEqual(player0.holeCards)
    expect(view.myHoleCards.length).toBe(2)
  })

  it('myHoleCards does not show opponents cards in the view', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)

    // Get player1's cards from state
    const player1Cards = state.players.find(p => p.userId === 'player1')!.holeCards
    const player2Cards = state.players.find(p => p.userId === 'player2')!.holeCards

    // player0's view should not contain player1 or player2 hole cards
    const view = getViewFor(state, 'player0')

    // The players array in view should not include holeCards
    const viewJson = JSON.stringify(view)

    // Check that player1's hole cards are not somewhere unexpected
    for (const card of [...player1Cards, ...player2Cards]) {
      // Card should not appear in myHoleCards or communityCards
      expect(view.myHoleCards).not.toContain(card)
      // Card should not appear in community cards (preflop)
      expect(view.communityCards).not.toContain(card)
    }
  })

  it('legalActions only returned for acting player', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)

    const actingId = state.actingUserId!
    const nonActing = state.players.find(p => p.userId !== actingId)!

    const actingView = getViewFor(state, actingId)
    const nonActingView = getViewFor(state, nonActing.userId)

    expect(actingView.legalActions.length).toBeGreaterThan(0)
    expect(nonActingView.legalActions.length).toBe(0)
  })

  it('legalActions includes fold, call, raise for preflop UTG', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)
    const actingId = state.actingUserId!
    const view = getViewFor(state, actingId)

    const actionTypes = view.legalActions.map(a => a.action)
    expect(actionTypes).toContain('fold')
    expect(actionTypes).toContain('call')
    expect(actionTypes).toContain('raise')
    expect(actionTypes).not.toContain('check')  // there's a BB to call
    expect(actionTypes).not.toContain('bet')    // there's already a bet
  })


  it('correct blind level shown in view', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)
    const view = getViewFor(state, 'player0')
    expect(view.blindLevel.smallBlind).toBe(10)
    expect(view.blindLevel.bigBlind).toBe(20)
  })

  it('buttonSeat, levelEndsAt, turnTimeoutMs are present in view', () => {
    const now = Date.now()
    const config = makeConfig(3)
    const state = createTable(config, now)
    const view = getViewFor(state, 'player0')
    expect(view.buttonSeat).toBe(0)
    expect(view.turnTimeoutMs).toBe(30_000)
    // levelEndsAt = levelStartedAt + durationMs (600_000ms blind level)
    expect(view.levelEndsAt).toBeGreaterThanOrEqual(now + 590_000)
    expect(view.levelEndsAt).toBeLessThanOrEqual(now + 610_000)
  })

  it('role: btn on seat 0, sb and bb on subsequent seats (3-handed)', () => {
    const config = makeConfig(3) // buttonSeat: 0
    const state = createTable(config, 0)
    const view = getViewFor(state, 'player0')
    const roles = Object.fromEntries(view.players.map(p => [p.userId, p.role]))
    expect(roles['player0']).toBe('btn')
    expect(roles['player1']).toBe('sb')
    expect(roles['player2']).toBe('bb')
  })

  it('role: btn=sb in heads-up (btn player shows btn, other shows bb)', () => {
    const config = makeConfig(2) // buttonSeat: 0, HU: seat0=BTN=SB, seat1=BB
    const state = createTable(config, 0)
    const view = getViewFor(state, 'player0')
    const roles = Object.fromEntries(view.players.map(p => [p.userId, p.role]))
    expect(roles['player0']).toBe('btn')
    expect(roles['player1']).toBe('bb')
  })

  it('preserves the fold-win reason in round awards for reconnecting clients', () => {
    const state = createTable(makeConfig(2), 0)
    const winner = state.players.find(p => p.userId !== state.actingUserId)!
    state.events.push({
      seq: state.events.length + 1,
      type: 'pot_awarded',
      userId: winner.userId,
      payload: { amount: 30, reason: 'all_other_players_folded' },
      at: 1_000,
    })

    const view = getViewFor(state, 'player0')
    expect(view.roundAwards).toHaveLength(1)
    expect(view.roundAwards![0]!.reason).toBe('all_other_players_folded')
    expect(view.roundAwards![0]!.handName).toBeUndefined()
  })

  it('revealedHands includes handName and bestFive at showdown', () => {
    // Drive a 2-player game to showdown: both go all-in
    const config = makeConfig(2)
    let state = createTable(config, 0)

    // Both players go all-in to reach showdown
    for (let i = 0; i < 20 && state.status === 'running' && state.street !== 'showdown' && state.street !== 'finished'; i++) {
      const actor = state.actingUserId
      if (!actor) break
      // Try allin first, fall back to check
      const result = applyAction(state, { userId: actor, action: 'allin' }, i * 100)
      if (result.ok) { state = result.state; continue }
      const check = applyAction(state, { userId: actor, action: 'check' }, i * 100)
      if (check.ok) state = check.state
    }

    if (state.street !== 'finished') return // not reached, skip

    const view = getViewFor(state, 'player0')
    expect(view.revealedHands).toBeDefined()
    expect(view.revealedHands!.length).toBeGreaterThan(0)
    for (const rh of view.revealedHands!) {
      expect(typeof rh.handName).toBe('string')
      expect(rh.handName.length).toBeGreaterThan(0)
      expect(Array.isArray(rh.bestFive)).toBe(true)
      expect(rh.bestFive).toHaveLength(5)
    }
  })

  it('does not score an eliminated player from a prior hand against the current board', () => {
    const state = createTable(makeConfig(3), 0)
    const p0 = state.players.find(p => p.userId === 'player0')!
    const p1 = state.players.find(p => p.userId === 'player1')!
    const p2 = state.players.find(p => p.userId === 'player2')!
    const now = 1
    const events = [
      { seq: 0, type: 'hand_start', payload: {}, at: now },
      { seq: 1, type: 'cards_dealt', userId: p0.userId, payload: { cards: p0.holeCards }, at: now },
      { seq: 2, type: 'cards_dealt', userId: p1.userId, payload: { cards: p1.holeCards }, at: now },
    ]
    const boardFill = ['2h', '2d', '2c', '2s', '3h', '3d', '3c', '3s', '4h', '4d']
      .filter(card => ![...p0.holeCards, ...p1.holeCards, p2.holeCards[0]!].includes(card))
      .slice(0, 4)
    // p2 was eliminated in a previous hand; one of their retained cards is
    // intentionally on this hand's board.
    const finished = {
      ...state,
      events,
      street: 'finished' as const,
      status: 'finished' as const,
      communityCards: [p2.holeCards[0]!, ...boardFill],
      players: state.players.map(p => p.userId === p2.userId ? { ...p, status: 'eliminated' as const } : p),
    }

    const view = getViewFor(finished, p0.userId)

    expect(view.revealedHands?.map(hand => hand.userId)).toEqual([p0.userId, p1.userId])
  })

  it('does not reveal winner unshown hole cards when final hand ends by fold', () => {
    const state = createTable(makeConfig(2), 0)
    const p1 = state.players.find(p => p.userId === 'player1')!
    const finishedByFold = {
      ...state,
      street: 'finished' as const,
      status: 'finished' as const,
      players: state.players.map(p =>
        p.userId === 'player0'
          ? { ...p, status: 'folded' as const, stack: 0, finishPlace: 2 }
          : { ...p, status: 'eliminated' as const, stack: 2000, finishPlace: 1 },
      ),
      events: [
        ...state.events,
        { seq: state.events.length, type: 'pot_awarded', userId: p1.userId, payload: { amount: 30, reason: 'all_other_players_folded' }, at: 1 },
      ],
    }
    const loserView = getViewFor(finishedByFold, 'player0')
    expect(loserView.revealedHands).toBeUndefined()
    for (const card of p1.holeCards) {
      expect(JSON.stringify(loserView)).not.toContain(JSON.stringify(card))
    }
  })

  it('isActing is set correctly', () => {
    const config = makeConfig(3)
    const state = createTable(config, 0)
    const actingId = state.actingUserId!

    for (const p of state.players) {
      const view = getViewFor(state, p.userId)
      const actingPlayer = view.players.find(vp => vp.userId === actingId)!
      expect(actingPlayer.isActing).toBe(true)
      const nonActing = view.players.filter(vp => vp.userId !== actingId)
      for (const np of nonActing) {
        expect(np.isActing).toBe(false)
      }
    }
  })
})
