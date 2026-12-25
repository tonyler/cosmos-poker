import { describe, it, expect } from 'vitest'
import { formatAtom, ordinal } from '../src/lib/atoms.js'
import { atomicBuyIn } from '../src/lib/api.js'

describe('ATOM amounts', () => {
  it('converts a typed buy-in to uatom without float rounding', () => {
    expect(atomicBuyIn('0.1')).toBe(100_000n)
    expect(atomicBuyIn('1.5')).toBe(1_500_000n)
    expect(atomicBuyIn('1000000')).toBe(1_000_000_000_000n)
  })
  it('refuses input that is not an exact amount', () => {
    for (const bad of ['', 'abc', '1.2.3', '-1', '0.0000001']) expect(() => atomicBuyIn(bad)).toThrow('Invalid buy-in')
  })
  it('formats uatom without trailing zeros', () => {
    expect(formatAtom('1500000')).toBe('1.5')
    expect(formatAtom('1000000')).toBe('1')
  })
})

describe('ordinal', () => {
  it('uses the right suffix', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 36].map(ordinal))
      .toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '36th'])
  })
})
