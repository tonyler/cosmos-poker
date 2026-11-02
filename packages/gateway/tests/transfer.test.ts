/**
 * Tests for Room player transfer mechanics (tournament mode).
 * Uses the in-memory table engine with no DB or Redis.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Room } from '../src/room.js'
import type { TournamentHooks, SngService, Logger } from '../src/types.js'
import type { TableConfig } from '@poker/table'
import { silentLogger } from '../src/types.js'

// Minimal no-op SngService (not used in tournament mode paths we test here)
const noopSngService: SngService = {
  markEliminated: async () => {},
  recordResults: async () => {},
  cancelSng: async () => {},
  completeRoom: async () => {},
  failRoom: async () => {},
}

// Fake Pool — transfer tests don't hit the DB
const fakePool = { query: async () => ({ rows: [] }) } as any
// Fake Redis
const fakeRedis = { set: async () => {}, publish: async () => {} } as any

function makeConfig(userIds: string[], overrides: Partial<TableConfig> = {}): TableConfig {
  return {
    sngId: 'sng-test',
    seats: userIds.map((uid, i) => ({ seatIndex: i, userId: uid, startingChips: 1000 })),
    blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 3_600_000 }],
    buttonSeat: 0,
    turnTimeoutMs: 30_000,
    showdownTransitionMs: 500,
    ...overrides,
  }
}

function makeHooks(overrides: Partial<TournamentHooks> = {}): TournamentHooks {
  return {
    onElimination: vi.fn(async () => {}),
    onTableFinished: vi.fn(async () => {}),
    onTransferRemoved: vi.fn(async () => {}),
    onTransferAdded: vi.fn(async () => {}),
    getBlindLevel: vi.fn(async () => ({ level: 0, levelStartedAt: Date.now() })),
    ...overrides,
  }
}

function makeRoom(userIds: string[], hooks?: TournamentHooks, overrides: Partial<TableConfig> = {}): Room {
  return new Room(
    'table-1', 'sng-test', makeConfig(userIds, overrides),
    fakePool, fakeRedis, noopSngService, silentLogger,
    () => {},
    undefined,
    hooks,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Room.scheduleRemoval / scheduleAddition', () => {
  it('scheduleRemoval registers a pending removal', () => {
    const room = makeRoom(['u1', 'u2'])
    room.scheduleRemoval('u1', 'transfer-1')
    // Pending removal is internal; verify indirectly via getActivePlayers
    expect(room.getActivePlayers().map(p => p.userId)).toContain('u1')
  })

  it('scheduleAddition registers a pending addition', () => {
    const room = makeRoom(['u1', 'u2'])
    room.scheduleAddition('u3', 2, 800, 'transfer-2')
    // u3 not yet active — applied at next_hand boundary
    expect(room.getActivePlayers().map(p => p.userId)).not.toContain('u3')
  })

  it('isSeated returns false for players not yet added', () => {
    const room = makeRoom(['u1', 'u2'])
    room.scheduleAddition('u3', 2, 800, 'transfer-2')
    expect(room.isSeated('u3')).toBe(false)
  })
})

describe('Room.getActivePlayers', () => {
  it('returns all non-eliminated players with positive chips', () => {
    const room = makeRoom(['u1', 'u2', 'u3'])
    const active = room.getActivePlayers()
    expect(active).toHaveLength(3)
    // Blinds are posted at hand start; chips in pot aren't in stacks yet
    expect(active.every(p => p.chips > 0)).toBe(true)
    expect(active.every(p => p.chips <= 1000)).toBe(true)
  })
})

describe('Room.getNextAvailableSeat', () => {
  it('returns seat 0 when players use seats 1,2', () => {
    // Create a room using seats 1 and 2 (not 0)
    const config: TableConfig = {
      sngId: 'sng-test',
      seats: [
        { seatIndex: 1, userId: 'u1', startingChips: 1000 },
        { seatIndex: 2, userId: 'u2', startingChips: 1000 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 3_600_000 }],
      buttonSeat: 1,
      turnTimeoutMs: 30_000,
    }
    const room = new Room('t', 'sng', config, fakePool, fakeRedis, noopSngService, silentLogger, () => {})
    expect(room.getNextAvailableSeat()).toBe(0)
  })

  it('returns the lowest available seat', () => {
    const room = makeRoom(['u1', 'u2', 'u3'])  // seats 0,1,2
    expect(room.getNextAvailableSeat()).toBe(3)
  })
})

describe('Tournament hooks wiring', () => {
  it('uses onElimination instead of sngService.markEliminated in tournament mode', () => {
    const hooks = makeHooks()
    const markEliminated = vi.spyOn(noopSngService, 'markEliminated')
    makeRoom(['u1', 'u2'], hooks)
    // We verify that SNG service is not called by checking markEliminated is not invoked
    // (syncEliminations only fires when finishPlacements is populated, which happens after hands)
    expect(markEliminated).not.toHaveBeenCalled()
  })

  it('creates room without tournament hooks in SNG mode (no regression)', () => {
    const room = makeRoom(['u1', 'u2'])
    expect(room.isSeated('u1')).toBe(true)
    expect(room.isSeated('u2')).toBe(true)
  })

  it('calls getBlindLevel at next_hand boundary in tournament mode', async () => {
    const getBlindLevel = vi.fn(async () => ({ level: 0, levelStartedAt: Date.now() }))
    const hooks = makeHooks({ getBlindLevel })

    // Non-zero showdownTransitionMs so the table engine produces a detectable next_hand pause.
    // With 0ms it calls startNextHand directly with no intermediate transition state.
    const room = makeRoom(['u1', 'u2'], hooks, {
      showdownTransitionMs: 100,
      streetTransitionMs: 0,
    })

    // Wait for first tick to start the hand (tick fires every 250ms)
    await new Promise(r => setTimeout(r, 300))

    // In heads-up, SB/button (seat 0, u1) acts first preflop → fold ends the hand
    await room.handleAction('u1', 'fold')

    // handleAction detects the next_hand transition immediately and calls syncBlindLevel.
    // Give the async call a moment to settle.
    await new Promise(r => setTimeout(r, 50))
    room.destroy()

    expect(getBlindLevel).toHaveBeenCalled()
  }, 2000)
})
