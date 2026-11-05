import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { CardFace, cardParts, SUIT_COLOR } from '../src/components/ui/Card.js'

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K']
const SUITS = ['h', 'd', 'c', 's']
const ALL_52 = SUITS.flatMap(s => RANKS.map(r => `${r}${s}`))

describe('cards', () => {
  it('parses every card in the deck', () => {
    expect(ALL_52).toHaveLength(52)
    for (const card of ALL_52) expect(() => cardParts(card)).not.toThrow()
    expect(cardParts('Td')).toEqual({ rank: '10', suit: 'd' })
    expect(cardParts('Ah')).toEqual({ rank: 'A', suit: 'h' })
  })

  it('throws on unknown notation', () => {
    expect(() => cardParts('Xh')).toThrow()
    expect(() => cardParts('Ax')).toThrow()
  })

  it('draws the rank and a vector suit (never a glyph that iOS could turn into emoji)', () => {
    const { container } = render(<CardFace card="Th" />)
    expect(container.textContent).toBe('10')
    expect(container.querySelectorAll('svg path')).toHaveLength(2)
    expect(container.querySelector('path')!.getAttribute('fill')).toBe(SUIT_COLOR.h)
  })
})
