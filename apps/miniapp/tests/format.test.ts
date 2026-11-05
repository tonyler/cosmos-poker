import { describe, it, expect } from 'vitest'
import { formatStart, ordinal } from '../src/lib/format.js'

describe('ordinal', () => {
  it('uses the right suffix', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 36].map(ordinal))
      .toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '36th'])
  })
})

describe('formatStart', () => {
  const now = new Date(2026, 10, 4, 10, 0)
  it('shows only the time today', () => {
    expect(formatStart(new Date(2026, 10, 4, 20, 0).toISOString(), now)).not.toMatch(/[A-Za-z]{3} /)
  })
  it('adds the weekday on another day', () => {
    const later = formatStart(new Date(2026, 10, 5, 20, 0).toISOString(), now)
    expect(later.startsWith(new Date(2026, 10, 5).toLocaleDateString([], { weekday: 'short' }))).toBe(true)
  })
  it('shows the date, not a repeat of today\'s weekday, a week ahead', () => {
    const nextWeek = formatStart(new Date(2026, 10, 11, 20, 0).toISOString(), now)
    expect(nextWeek.startsWith(new Date(2026, 10, 11).toLocaleDateString([], { weekday: 'short' }))).toBe(false)
    expect(nextWeek).toContain(new Date(2026, 10, 11).toLocaleDateString([], { month: 'short', day: 'numeric' }))
  })
})
