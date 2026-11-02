import { describe, it, expect } from 'vitest'
import { atomToUatom } from '../src/screens/Wallet.js'

describe('atomToUatom', () => {
  it('converts whole ATOM to uatom', () => {
    expect(atomToUatom('1')).toBe(1_000_000n)
    expect(atomToUatom('10')).toBe(10_000_000n)
  })

  it('converts fractional ATOM without float rounding error', () => {
    // 0.1 * 1_000_000 in float = 100000.00000000001 — BigInt path is exact
    expect(atomToUatom('0.1')).toBe(100_000n)
    expect(atomToUatom('1.5')).toBe(1_500_000n)
    expect(atomToUatom('0.000001')).toBe(1n)
  })

  it('truncates sub-uatom precision', () => {
    expect(atomToUatom('0.0000001')).toBe(0n)
    expect(atomToUatom('1.1234567')).toBe(1_123_456n)
  })

  it('returns null for invalid input', () => {
    expect(atomToUatom('')).toBeNull()
    expect(atomToUatom('abc')).toBeNull()
    expect(atomToUatom('1.2.3')).toBeNull()
  })

  it('handles large amounts without overflow', () => {
    expect(atomToUatom('1000000')).toBe(1_000_000_000_000n)
  })
})
