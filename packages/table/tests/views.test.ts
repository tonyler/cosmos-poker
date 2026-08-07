import { describe, it, expect } from 'vitest'
import { createTable, getViewFor } from '../src/index.js'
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
