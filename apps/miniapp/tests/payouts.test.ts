import { describe, it, expect } from 'vitest'
import { computePayoutPreview, payoutSplitBps } from '../src/lib/payouts.js'

describe('payout previews (match backend payoutSplit)', () => {
  it('pays 1 place for 2-3 players (100%)', () => {
    expect(payoutSplitBps(2)).toEqual([{ place: 1, pctBps: 10000 }])
    expect(computePayoutPreview(2_000_000n, 2)).toEqual([
      { place: 1, pct: 100, amountUatom: '2000000' },
    ])
  })

  it('pays 2 places for 4-12 players (65% / 35%)', () => {
    expect(computePayoutPreview(4_000_000n, 4)).toEqual([
      { place: 1, pct: 65, amountUatom: '2600000' },
      { place: 2, pct: 35, amountUatom: '1400000' },
    ])
    expect(computePayoutPreview(12_000_000n, 12)).toEqual([
      { place: 1, pct: 65, amountUatom: '7800000' },
      { place: 2, pct: 35, amountUatom: '4200000' },
    ])
  })

  it('pays 3 places for >12 players (50% / 30% / 20%) and gives rounding remainder to 1st', () => {
    const lines = computePayoutPreview(10_000_001n, 18)
    expect(lines.map((l) => l.pct)).toEqual([50, 30, 20])
    const sum = lines.reduce((acc, l) => acc + BigInt(l.amountUatom), 0n)
    expect(sum).toBe(10_000_001n)
    expect(lines[0]!.amountUatom).toBe('5000001')
  })
})
