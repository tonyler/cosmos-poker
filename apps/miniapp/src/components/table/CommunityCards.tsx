import { AnimatePresence, motion } from 'framer-motion'
import type { Card, RevealedHand } from '../../types.js'
import { FlippingCard } from '../ui/FlippingCard.js'
import { CARD_DIMS, CARD_RADIUS } from '../ui/Card.js'
import { MS, sec } from '../../lib/motion.js'

interface CommunityCardsProps {
  cards: Card[]
  handNumber: number
  revealedHands?: RevealedHand[]
  /** Winners of this hand, once known: their best five lift, the rest dim. */
  winnerIds?: Set<string>
  /** When each newly dealt card turns, by index (from the director). */
  dealAt?: Record<number, number>
  /** When the winning cards light up. */
  emphasisMs?: number
}

const { w: W, h: H } = CARD_DIMS.sm
const GAP = 5

export function CommunityCards({ cards, handNumber, revealedHands, winnerIds, dealAt = {}, emphasisMs = 0 }: CommunityCardsProps) {
  const best = new Set<Card>()
  const settled = Boolean(winnerIds?.size && revealedHands?.length)
  if (settled) {
    for (const hand of revealedHands!) if (winnerIds!.has(hand.userId)) hand.bestFive.forEach((c) => best.add(c))
  }

  return (
    <div data-testid="community-cards" style={{ display: 'flex', gap: GAP, alignItems: 'center' }}>
      {Array.from({ length: 5 }, (_, i) => {
        const card = cards[i]
        return (
          <div key={i} style={{ position: 'relative', width: W, height: H }}>
            {/* An empty place on the felt, not a face-down card */}
            <div style={{ position: 'absolute', inset: 0, borderRadius: CARD_RADIUS, border: '1px solid rgba(167,139,250,0.16)', background: 'rgba(255,255,255,0.025)' }} />
            <AnimatePresence>
              {card && (
                <motion.div
                  key={`${handNumber}-${i}-${card}`}
                  exit={{ opacity: 0, y: -10, scale: 0.92, transition: { duration: sec(MS.clear) } }}
                  style={{ position: 'absolute', inset: 0 }}
                >
                  <FlippingCard
                    card={card}
                    size="sm"
                    {...(dealAt[i] !== undefined
                      // Dealt from the middle of the board out to its place, then turned.
                      ? { appearMs: Math.max(0, dealAt[i]! - MS.dealFlight), flipMs: dealAt[i]!, from: { x: (2 - i) * (W + GAP), y: -6 } }
                      : {})}
                    highlighted={settled && best.has(card)}
                    dim={settled && !best.has(card)}
                    emphasisMs={emphasisMs}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )
      })}
    </div>
  )
}
