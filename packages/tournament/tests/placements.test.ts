import { describe, it, expect } from 'vitest'
import { assignFinishPlaces } from '../src/placements.js'
import type { Elimination } from '../src/types.js'

const t = (ms: number): Date => new Date(ms)

describe('assignFinishPlaces', () => {
  it('returns empty array for no eliminations', () => {
    expect(assignFinishPlaces([], 9)).toEqual([])
  })

  it('assigns sequential places in reverse elimination order', () => {
    const eliminations: Elimination[] = [
      { userId: 'u1', eliminatedAt: t(1000), startingChips: 1000 },
      { userId: 'u2', eliminatedAt: t(2000), startingChips: 1000 },
      { userId: 'u3', eliminatedAt: t(3000), startingChips: 1000 },
    ]
    // Total players = 4 (3 eliminated + 1 winner)
    const result = assignFinishPlaces(eliminations, 4)
    const byUser = Object.fromEntries(result.map(p => [p.userId, p.place]))
    expect(byUser['u1']).toBe(4)  // first out → last place
    expect(byUser['u2']).toBe(3)
    expect(byUser['u3']).toBe(2)
  })

  it('tiebreaks simultaneous eliminations by startingChips (lower chips → worse place)', () => {
    const eliminations: Elimination[] = [
      { userId: 'u1', eliminatedAt: t(1000), startingChips: 1500 },  // bigger stack
      { userId: 'u2', eliminatedAt: t(1000), startingChips: 800 },   // smaller stack → worse place
    ]
    const result = assignFinishPlaces(eliminations, 3)
    const byUser = Object.fromEntries(result.map(p => [p.userId, p.place]))
    expect(byUser['u2']).toBeGreaterThan(byUser['u1']!)  // u2 gets higher place number (worse)
  })

  it('does not modify the input array', () => {
    const eliminations: Elimination[] = [
      { userId: 'u1', eliminatedAt: t(2000), startingChips: 1000 },
      { userId: 'u2', eliminatedAt: t(1000), startingChips: 1000 },
    ]
    const copy = [...eliminations]
    assignFinishPlaces(eliminations, 3)
    expect(eliminations).toEqual(copy)
  })

  it('handles single elimination', () => {
    const result = assignFinishPlaces(
      [{ userId: 'u1', eliminatedAt: t(1000), startingChips: 1000 }],
      2,
    )
    expect(result).toEqual([{ userId: 'u1', place: 2 }])
  })

  it('produces correct places for 9-player tournament (8 eliminations)', () => {
    const eliminations: Elimination[] = Array.from({ length: 8 }, (_, i) => ({
      userId: `u${i + 1}`,
      eliminatedAt: t((i + 1) * 1000),
      startingChips: 1000,
    }))
    const result = assignFinishPlaces(eliminations, 9)
    const places = result.map(p => p.place).sort((a, b) => a - b)
    expect(places).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
  })
})
