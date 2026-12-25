import { describe, it, expect, vi } from 'vitest'
import { filterEventFor, Room } from '../src/room.js'
import type { GameEvent, TableConfig, TableState } from '@poker/table'

function makeEvent(seq: number, type: string, extra: Partial<GameEvent> = {}): GameEvent {
  return { seq, type, payload: {}, at: 0, ...extra }
}

function makeState(street: TableState['street'], events: GameEvent[]): TableState {
  // ponytail: minimal stub — only the fields filterEventFor reads
  return {
    street,
    events,
  } as unknown as TableState
}

describe('filterEventFor — seed_reveal guard', () => {
  it('suppresses seed_reveal mid-hand (no pot_awarded, preflop)', () => {
    const handStart = makeEvent(1, 'hand_start')
    const blinds = makeEvent(2, 'blinds_posted')
    // Rogue seed_reveal injected mid-hand before any pot_awarded
    const rogueReveal = makeEvent(3, 'seed_reveal', { payload: { seed: 'bad' } })

    const state = makeState('preflop', [handStart, blinds, rogueReveal])
    expect(filterEventFor(rogueReveal, 'player0', state)).toBeNull()
  })

  it('suppresses seed_reveal on flop even if prior hand had pot_awarded', () => {
    // Hand 1 events
    const h1Start = makeEvent(1, 'hand_start')
    const h1PotAwarded = makeEvent(5, 'pot_awarded')
    const h1SeedReveal = makeEvent(4, 'seed_reveal')
    // Hand 2 starts — rogue reveal mid-flop
    const h2Start = makeEvent(10, 'hand_start')
    const rogueReveal = makeEvent(12, 'seed_reveal', { payload: { seed: 'bad' } })

    const state = makeState('flop', [h1Start, h1SeedReveal, h1PotAwarded, h2Start, rogueReveal])
    expect(filterEventFor(rogueReveal, 'player0', state)).toBeNull()
  })

  it('suppresses seed_reveal on live WebSocket even at showdown or finished (never leaks mucked cards)', () => {
    const handStart = makeEvent(1, 'hand_start')
    const seedReveal = makeEvent(5, 'seed_reveal', { payload: { seed: 'abc' } })
    const potAwarded = makeEvent(6, 'pot_awarded')

    expect(filterEventFor(seedReveal, 'player0', makeState('showdown', [handStart, seedReveal, potAwarded]))).toBeNull()
    expect(filterEventFor(seedReveal, 'player0', makeState('finished', [handStart, seedReveal, potAwarded]))).toBeNull()
  })

  it('suppresses seed_reveal on fold-end', () => {
    const handStart = makeEvent(1, 'hand_start')
    const seedReveal = makeEvent(3, 'seed_reveal', { payload: { seed: 'xyz' } })
    const potAwarded = makeEvent(4, 'pot_awarded', { payload: { reason: 'all_other_players_folded' } })

    const state = makeState('preflop', [handStart, seedReveal, potAwarded])
    expect(filterEventFor(seedReveal, 'player0', state)).toBeNull()
  })
})

describe('Room logNewEvents — secret redaction', () => {
  it('never logs plaintext hole cards or shuffle seed', async () => {
    const infoLogs: { fields: Record<string, unknown>; msg: string }[] = []
    const logger = {
      info: (fields: Record<string, unknown>, msg: string) => infoLogs.push({ fields, msg }),
      warn: vi.fn(),
      error: vi.fn(),
    }
    const config: TableConfig = {
      sngId: 'sng-log-test',
      seats: [
        { seatIndex: 0, userId: 'p0', startingChips: 1000 },
        { seatIndex: 1, userId: 'p1', startingChips: 1000 },
      ],
      blindStructure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 600_000 }],
      buttonSeat: 0,
      turnTimeoutMs: 30_000,
    }
    const mockRedis = { set: vi.fn().mockResolvedValue('OK'), publish: vi.fn().mockResolvedValue(1) } as any
    const mockPool = { query: vi.fn().mockResolvedValue({ rows: [] }) } as any
    const mockSng = {
      markEliminated: vi.fn().mockResolvedValue(undefined),
      recordResults: vi.fn().mockResolvedValue(undefined),
      recordEarlyEnd: vi.fn().mockResolvedValue(undefined),
      completeRoom: vi.fn().mockResolvedValue(undefined),
      failRoom: vi.fn().mockResolvedValue(undefined),
    }

    const room = new Room('table-1', 'sng-log-test', config, mockPool, mockRedis, mockSng, logger, () => {})
    try {
      // Fold hand 1 -> starts hand 2 and triggers broadcastViews() -> logNewEvents()
      // which logs hand 2's cards_dealt (and previously hand 1's seed_reveal)
      await room.handleAction('p0', 'fold')

      const dealtLogs = infoLogs.filter(l => l.msg === 'cards_dealt')
      expect(dealtLogs.length).toBeGreaterThanOrEqual(2)
      for (const entry of dealtLogs) {
        expect(entry.fields).not.toHaveProperty('cards')
        expect(entry.fields.cardCount).toBe(2)
      }

      for (const entry of infoLogs) {
        expect(entry.fields).not.toHaveProperty('seed')
      }
    } finally {
      room.destroy()
    }
  })
})
