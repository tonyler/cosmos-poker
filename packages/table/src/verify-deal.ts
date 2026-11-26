/**
 * Provably-fair deal verifier.
 *
 * For any completed hand, a player can run this to confirm:
 *   1. sha256(revealed_seed) === seedCommitment published in hand_start
 *   2. Re-running the same Fisher-Yates shuffle with that seed produces
 *      the exact cards that were dealt — i.e. the server didn't choose
 *      cards after seeing players' actions.
 *
 * Usage (CLI):
 *   node --import tsx/esm src/verify-deal.ts <events.json>
 *
 * Or import verifyDeal() directly in tests / dispute resolution.
 */

import { createHash } from 'node:crypto'
import { freshDeck, shuffleWithSeed } from './deck.js'
import type { GameEvent } from './types.js'

export interface VerifyResult {
  ok: boolean
  reason?: string
  handNumber?: number
}

/**
 * Verify a single hand's shuffle.
 *
 * Accepts either:
 *   - A full game event log (verifies the first hand found), or
 *   - A pre-sliced log for a specific hand.
 *
 * Scopes itself to the events between the first hand_start and the next
 * hand_start so that multi-hand logs don't bleed cards across hands.
 */
export function verifyDeal(events: GameEvent[]): VerifyResult {
  const handStartIdx = events.findIndex(e => e.type === 'hand_start')
  if (handStartIdx === -1) return { ok: false, reason: 'no hand_start event' }

  const handStart = events[handStartIdx]

  // Scope to this hand only: stop before the next hand_start
  const nextHandStartIdx = events.findIndex((e, i) => i > handStartIdx && e.type === 'hand_start')
  const handEvents = nextHandStartIdx === -1
    ? events.slice(handStartIdx)
    : events.slice(handStartIdx, nextHandStartIdx)

  const seedReveal = handEvents.find(e => e.type === 'seed_reveal')
  if (!seedReveal) return { ok: false, reason: 'no seed_reveal event — hand may not have reached showdown' }

  const commitment = handStart.payload.seedCommitment as string | null
  if (!commitment) return { ok: false, reason: 'hand_start has no seedCommitment (replay hand)' }

  const seed = seedReveal.payload.seed as string
  const handNumber = handStart.payload.handNumber as number

  // 1. Verify commitment
  const actual = createHash('sha256').update(seed, 'hex').digest('hex')
  if (actual !== commitment) {
    return {
      ok: false,
      reason: `seed commitment mismatch: sha256(${seed}) = ${actual}, expected ${commitment}`,
      handNumber,
    }
  }

  // 2. Replay the shuffle and compare dealt cards for this hand only
  const dealtEvents = handEvents.filter(e => e.type === 'cards_dealt')
  if (dealtEvents.length === 0) return { ok: false, reason: 'no cards_dealt events' }

  const replayedDeck = shuffleWithSeed(freshDeck(), seed)
  let cursor = 0
  for (const evt of dealtEvents) {
    const cards = evt.payload.cards as string[] | undefined
    if (!Array.isArray(cards)) {
      return {
        ok: false,
        reason: 'cards_dealt events are redacted — live streams hide opponent hole cards. Run verifyDeal against a full event log from hand_histories.',
        handNumber,
      }
    }
    for (const card of cards) {
      if (replayedDeck[cursor] !== card) {
        return {
          ok: false,
          reason: `card mismatch at position ${cursor}: got ${replayedDeck[cursor]}, expected ${card}`,
          handNumber,
        }
      }
      cursor++
    }
  }

  return { ok: true, handNumber }
}

// CLI entrypoint
if (process.argv[1]?.endsWith('verify-deal.ts') || process.argv[1]?.endsWith('verify-deal.js')) {
  const { readFileSync } = await import('node:fs')
  const file = process.argv[2]
  if (!file) {
    console.error('Usage: node verify-deal.ts <events.json>')
    process.exit(1)
  }
  const events: GameEvent[] = JSON.parse(readFileSync(file, 'utf8'))
  const result = verifyDeal(events)
  if (result.ok) {
    console.log(`✓ Hand ${result.handNumber}: deal verified — seed commitment matches and cards replay correctly`)
  } else {
    console.error(`✗ Hand ${result.handNumber ?? '?'}: ${result.reason}`)
    process.exit(1)
  }
}
