import type { Elimination, Placement } from './types.js'

/** Assigns finish places to eliminated players.
 *
 *  Ordering rules (matching the single-table engine):
 *  - Earliest eliminated → highest place number (worst finish)
 *  - Tie on eliminatedAt ms → lower startingChips → worse place
 *
 *  The returned array covers only eliminated players; the surviving winner
 *  is assigned place 1 separately by the coordinator. */
export function assignFinishPlaces(eliminations: Elimination[], totalPlayers: number): Placement[] {
  if (eliminations.length === 0) return []

  const sorted = [...eliminations].sort((a, b) => {
    const dt = a.eliminatedAt.getTime() - b.eliminatedAt.getTime()
    if (dt !== 0) return dt
    return a.startingChips - b.startingChips  // lower chips → earlier bust order → higher place number
  })

  // First eliminated gets place = totalPlayers, last eliminated gets place = 2
  return sorted.map((e, i) => ({ userId: e.userId, place: totalPlayers - i }))
}
