import { describe, it, expect } from 'vitest'
import { filterEventFor } from '../src/room.js'
import type { GameEvent, TableState } from '@poker/table'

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

  it('passes seed_reveal when street is finished and pot_awarded exists', () => {
    const handStart = makeEvent(1, 'hand_start')
    const seedReveal = makeEvent(5, 'seed_reveal', { payload: { seed: 'abc' } })
    const potAwarded = makeEvent(6, 'pot_awarded')

    const state = makeState('finished', [handStart, seedReveal, potAwarded])
    expect(filterEventFor(seedReveal, 'player0', state)).toBe(seedReveal)
  })

  it('passes seed_reveal on fold-end: street finished, pot_awarded after hand_start (even after seed_reveal in seq)', () => {
    // Fold-end order: seed_reveal emitted BEFORE pot_awarded
    const handStart = makeEvent(1, 'hand_start')
    const seedReveal = makeEvent(3, 'seed_reveal', { payload: { seed: 'xyz' } })
    const potAwarded = makeEvent(4, 'pot_awarded')

    const state = makeState('finished', [handStart, seedReveal, potAwarded])
    expect(filterEventFor(seedReveal, 'player0', state)).toBe(seedReveal)
  })
})
