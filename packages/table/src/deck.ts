import { randomBytes, createHash } from 'node:crypto'
import type { Card } from './types.js'

/** sha256(seed) published in hand_start so players can verify the deal post-hand. */
export function commitSeed(seed: string): string {
  return createHash('sha256').update(seed, 'hex').digest('hex')
}

const RANKS = ['2','3','4','5','6','7','8','9','T','J','Q','K','A']
const SUITS = ['h','d','c','s']

export function freshDeck(): Card[] {
  return RANKS.flatMap(r => SUITS.map(s => `${r}${s}`))
}

/**
 * Deterministic Fisher-Yates shuffle driven by a seed.
 * Uses sha256(seed || counter) as a byte stream so the shuffle
 * is fully reproducible from the seed — enabling the verifier.
 *
 * This is the canonical algorithm; both shuffle() and verifyDeal()
 * must use it to agree on the deck order.
 */
export function shuffleWithSeed(deck: Card[], seedHex: string): Card[] {
  const arr = [...deck]
  let counter = 0
  let buf = Buffer.alloc(0)

  function refill(): void {
    buf = Buffer.concat([
      buf,
      createHash('sha256')
        .update(Buffer.from(seedHex, 'hex'))
        .update(Buffer.from(String(counter)))
        .digest(),
    ])
    counter++
  }

  function randInt(max: number): number {
    if (max <= 1) return 0
    const limit = Math.floor(0x100000000 / max) * max
    let val: number
    do {
      while (buf.length < 4) refill()
      val = buf.readUInt32BE(0)
      buf = buf.subarray(4)
    } while (val >= limit)
    return val % max
  }

  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export function shuffle(deck: Card[]): { shuffled: Card[]; seed: string } {
  const seed = randomBytes(32).toString('hex')
  return { shuffled: shuffleWithSeed(deck, seed), seed }
}

export function deal(deck: Card[], n: number): { cards: Card[]; remaining: Card[] } {
  return { cards: deck.slice(0, n), remaining: deck.slice(n) }
}
