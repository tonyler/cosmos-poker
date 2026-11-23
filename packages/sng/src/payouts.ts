import type { PayoutSpec } from './types.js'

/** Seats per table, and per tournament table. */
export const TABLE_SIZE = 6

const SPLITS: Record<number, number[]> = { 1: [10000], 2: [6500, 3500], 3: [5000, 3000, 2000] }

/** How every game pays, in basis points by place, from how many played:
 * 1 place up to 3 players, 2 up to two tables, then 3 (a tournament's final
 * then has at least three players). */
export function payoutSplit(players: number): PayoutSpec[] {
  let finalists = players
  while (finalists > TABLE_SIZE) finalists = Math.ceil(finalists / TABLE_SIZE)
  const paid = players <= 3 ? 1 : players <= 2 * TABLE_SIZE ? 2 : Math.min(3, finalists)
  return SPLITS[paid]!.map((pctBps, i) => ({ place: i + 1, pctBps }))
}

/** What each paid place wins from a prize pool, first place first. Rounding
 * leftovers go to first, as at settlement. */
export function prizes(pool: bigint, players: number): { place: number; amountUatom: bigint }[] {
  const split = payoutSplit(players).map(({ place, pctBps }) => ({ place, amountUatom: (pool * BigInt(pctBps)) / 10000n }))
  const paid = split.reduce((sum, p) => sum + p.amountUatom, 0n)
  if (split[0]) split[0].amountUatom += pool - paid
  return split
}
