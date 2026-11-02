import { describe, it, expect, beforeEach } from 'vitest'
import { useStore } from '../src/store/index.js'
import type { ClientView } from '../src/types.js'

function makeView(overrides: Partial<ClientView> = {}): ClientView {
  return {
    sngId: 'sng_test',
    handNumber: 1,
    myUserId: 'usr_001',
    myHoleCards: ['Ah', 'Kd'],
    communityCards: [],
    players: [],
    pots: [],
    potTotal: 0,
    currentBet: 0,
    actingUserId: null,
    actingDeadline: null,
    street: 'preflop',
    legalActions: [],
    minRaise: 100,
    blindLevel: { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMs: 300000 },
    buttonSeat: 0,
    levelEndsAt: Date.now() + 300000,
    turnTimeoutMs: 30000,
    status: 'running',
    finishPlacements: [],
    ...overrides,
  }
}

describe('replaceView store action', () => {
  beforeEach(() => {
    // Reset store to initial state between tests
    useStore.setState({
      view: null,
      lastSeq: 0,
    })
  })

  it('replaces view street from preflop to flop', () => {
    const store = useStore.getState()

    const initial = makeView({ street: 'preflop', handNumber: 1 })
    store.replaceView(initial, 1)

    expect(useStore.getState().view?.street).toBe('preflop')
    expect(useStore.getState().lastSeq).toBe(1)

    const updated = makeView({ street: 'flop', handNumber: 1 })
    store.replaceView(updated, 2)

    expect(useStore.getState().view?.street).toBe('flop')
    expect(useStore.getState().lastSeq).toBe(2)
  })

  it('updates handNumber on replace', () => {
    const store = useStore.getState()

    store.replaceView(makeView({ handNumber: 1 }), 1)
    expect(useStore.getState().view?.handNumber).toBe(1)

    store.replaceView(makeView({ handNumber: 2 }), 2)
    expect(useStore.getState().view?.handNumber).toBe(2)
  })

  it('updates lastSeq to the new seq', () => {
    const store = useStore.getState()
    store.replaceView(makeView(), 42)
    expect(useStore.getState().lastSeq).toBe(42)
    store.replaceView(makeView(), 99)
    expect(useStore.getState().lastSeq).toBe(99)
  })

  it('completely replaces view — old optional fields not leaked', () => {
    const store = useStore.getState()

    const withReveal = makeView({
      street: 'showdown',
      revealedHands: [
        { userId: 'usr_001', cards: ['Ah', 'Kd'], handName: 'Pair', bestFive: ['Ah', 'Kd', '2c', '3d', '4s'] },
      ],
    })
    store.replaceView(withReveal, 1)
    expect(useStore.getState().view?.revealedHands).toBeDefined()

    // New view has NO revealedHands
    const withoutReveal = makeView({ street: 'preflop' })
    store.replaceView(withoutReveal, 2)

    // Should be gone — not leaked from previous view
    expect(useStore.getState().view?.revealedHands).toBeUndefined()
  })

  it('replaces community cards wholesale', () => {
    const store = useStore.getState()

    store.replaceView(makeView({ communityCards: ['2h', '7d', 'Qc'] }), 1)
    expect(useStore.getState().view?.communityCards).toHaveLength(3)

    store.replaceView(makeView({ communityCards: ['2h', '7d', 'Qc', '9s'] }), 2)
    expect(useStore.getState().view?.communityCards).toHaveLength(4)
    // Verify it's the new array, not merged
    expect(useStore.getState().view?.communityCards[3]).toBe('9s')
  })

  it('clears cached table state when a room is unavailable', () => {
    const store = useStore.getState()
    useStore.setState({
      sngId: 'sng_test',
      tableId: 'sng_test',
      preAction: 'call',
      pendingEvents: [{ seq: 1, type: 'action', payload: {}, at: Date.now() }],
    })
    store.replaceView(makeView(), 42)

    store.clearTable()

    expect(useStore.getState()).toMatchObject({
      sngId: null,
      tableId: null,
      view: null,
      lastSeq: 0,
      preAction: null,
      pendingEvents: [],
      toast: null,
    })
  })

  it('does not let an old showdown dismissal clear a newer hand award', () => {
    useStore.setState({
      handAwards: [{ userId: 'usr_001', amount: 100 }],
      handAwardsHandNumber: 2,
      showdownActive: true,
    })

    useStore.getState().clearHandAwardsForHand(1)
    expect(useStore.getState().handAwardsHandNumber).toBe(2)
    expect(useStore.getState().handAwards).toHaveLength(1)

    useStore.getState().clearHandAwardsForHand(2)
    expect(useStore.getState().handAwards).toEqual([])
    expect(useStore.getState().showdownActive).toBe(false)
  })
})
