// Pure payout-split preview matching packages/sng/src/payouts.ts and sng.ts.
// Used only for UI previews (Waiting Room / Result); the server remains authoritative.

const TABLE_SIZE = 6
const SPLITS: Record<number, number[]> = {
  1: [10000],
  2: [6500, 3500],
  3: [5000, 3000, 2000],
}

export interface PayoutLine {
  place: number
  pct: number
  amountUatom: string
}

/** Exact basis-point split by entrant count (matches backend payoutSplit). */
export function payoutSplitBps(players: number): { place: number; pctBps: number }[] {
  const n = Math.max(1, Math.floor(players))
  let finalists = n
  while (finalists > TABLE_SIZE) finalists = Math.ceil(finalists / TABLE_SIZE)
  const paid = n <= 3 ? 1 : n <= 2 * TABLE_SIZE ? 2 : Math.min(3, finalists)
  return SPLITS[paid]!.map((pctBps, i) => ({ place: i + 1, pctBps }))
}

/**
 * Exact BigInt payout amounts for a prize pool, matching server rounding:
 * any division remainder goes to 1st place so payouts sum to prizePool exactly.
 */
export function computePayoutPreview(prizePoolUatom: bigint, players: number): PayoutLine[] {
  const specs = payoutSplitBps(players)
  if (prizePoolUatom <= 0n) {
    return specs.map((s) => ({ place: s.place, pct: s.pctBps / 100, amountUatom: '0' }))
  }
  const raw = specs.map((s) => (prizePoolUatom * BigInt(s.pctBps)) / 10000n)
  const sum = raw.reduce((a, b) => a + b, 0n)
  const remainder = prizePoolUatom - sum
  return specs.map((s, i) => ({
    place: s.place,
    pct: s.pctBps / 100,
    amountUatom: String(i === 0 ? raw[i]! + remainder : raw[i]!),
  }))
}
