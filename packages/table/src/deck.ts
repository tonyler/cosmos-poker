import { randomBytes } from 'node:crypto'
import type { Card } from './types.js'

const RANKS = ['2','3','4','5','6','7','8','9','T','J','Q','K','A']
const SUITS = ['h','d','c','s']

export function freshDeck(): Card[] {
  return RANKS.flatMap(r => SUITS.map(s => `${r}${s}`))
}

function cryptoRandInt(max: number): number {
  if (max <= 1) return 0
  const limit = Math.floor(0x100000000 / max) * max
  let val: number
  do {
    val = randomBytes(4).readUInt32BE(0)
  } while (val >= limit)
  return val % max
}

export function shuffle(deck: Card[]): { shuffled: Card[]; seed: string } {
  const seed = randomBytes(32).toString('hex')
  const arr = [...deck]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = cryptoRandInt(i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return { shuffled: arr, seed }
}

export function deal(deck: Card[], n: number): { cards: Card[]; remaining: Card[] } {
  return { cards: deck.slice(0, n), remaining: deck.slice(n) }
}
