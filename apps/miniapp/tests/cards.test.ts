import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cardAssetId } from '../src/assets/cards/index.js'

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src/assets/cards')

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K']
const SUITS = ['h', 'd', 'c', 's']

const ALL_52 = SUITS.flatMap(s => RANKS.map(r => `${r}${s}`))

describe('cardAssetId', () => {
  it('covers all 52 cards without throwing', () => {
    expect(ALL_52).toHaveLength(52)
    for (const card of ALL_52) {
      expect(() => cardAssetId(card)).not.toThrow()
    }
  })

  it('spot-checks known mappings', () => {
    expect(cardAssetId('Ah')).toBe('heartAce')
    expect(cardAssetId('Td')).toBe('diamond10')
    expect(cardAssetId('2c')).toBe('club2')
    expect(cardAssetId('Ks')).toBe('spadeKing')
    expect(cardAssetId('Qh')).toBe('heartQueen')
    expect(cardAssetId('Js')).toBe('spadeJack')
  })

  it('every card maps to an SVG file that exists on disk', () => {
    for (const card of ALL_52) {
      const id = cardAssetId(card)
      const path = join(ASSETS_DIR, `${id}.svg`)
      expect(existsSync(path), `Missing SVG for ${card}: ${id}.svg`).toBe(true)
    }
  })

  it('throws on unknown notation', () => {
    expect(() => cardAssetId('Xh')).toThrow()
    expect(() => cardAssetId('Ax')).toThrow()
  })
})
