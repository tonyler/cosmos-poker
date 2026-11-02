import { useLayoutEffect, useRef, useState } from 'react'
import type { Card, Street, RevealedHand } from '../../types.js'
import { FlippingCard } from '../ui/FlippingCard.js'
import { PlayingCard } from '../ui/PlayingCard.js'

interface CommunityCardsProps {
  cards: Card[]
  street: Street
  revealedHands?: RevealedHand[]
  myUserId: string
  potTotal: number
  winnerIds?: Set<string>
}

export function CommunityCards({ cards, street, revealedHands, potTotal, winnerIds }: CommunityCardsProps) {
  // Track which indices should animate on next render
  const [animatingIndices, setAnimatingIndices] = useState<ReadonlySet<number>>(new Set())
  // Bump this key when a new hand resets the board so FlippingCard keys change
  const [flipGeneration, setFlipGeneration] = useState(0)
  const prevCardsRef = useRef<Card[]>([])
  const mountedRef = useRef(false)

  // This must run before the browser paints. A normal effect briefly renders a
  // newly dealt card face-up, then replaces it with its back for the flip.
  useLayoutEffect(() => {
    if (!mountedRef.current) {
      // First render — cards already on board (reconnect mid-game). Don't animate.
      mountedRef.current = true
      prevCardsRef.current = cards
      return
    }

    const prev = prevCardsRef.current
    const curr = cards

    if (curr.length > prev.length) {
      // New cards arrived — animate exactly the new ones
      const newIdxs = new Set<number>()
      for (let i = prev.length; i < curr.length; i++) newIdxs.add(i)
      setAnimatingIndices(newIdxs)
    } else if (curr.length < prev.length) {
      // Hand reset — clear animation state and bump generation key
      setAnimatingIndices(new Set())
      setFlipGeneration((g) => g + 1)
    }

    prevCardsRef.current = curr
  }, [cards])

  // Which community cards are in any winning best-five hand?
  // If winnerIds is provided, only highlight cards from winners' hands.
  const bestFiveSet = new Set<Card>()
  if ((street === 'showdown' || street === 'finished') && revealedHands) {
    for (const hand of revealedHands) {
      if (!winnerIds || winnerIds.size === 0 || winnerIds.has(hand.userId)) {
        for (const card of hand.bestFive) bestFiveSet.add(card)
      }
    }
  }

  return (
    <div
      data-testid="community-cards"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
      }}
    >
      {/* Pot total */}
      <div
        style={{
          fontFamily: 'DM Mono, monospace',
          fontSize: 13,
          fontWeight: 500,
          color: '#e2e8f0',
        }}
      >
        Pot: {potTotal.toLocaleString()}
      </div>

      {/* Cards row — always 5 slots */}
      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        {Array.from({ length: 5 }, (_, i) => {
          const card = cards[i] ?? null
          const isAnimating = animatingIndices.has(i)
          return (
            <FlippingCard
              key={`gen${flipGeneration}-slot${i}`}
              card={card}
              size="sm"
              highlighted={card !== null && bestFiveSet.has(card)}
              shouldAnimate={isAnimating}
              // A board arrives as one server update, so reveal the whole
              // batch together. Per-card staggering made the last flop card
              // visibly late and felt like a network/rendering delay.
              delayMs={0}
            />
          )
        })}
      </div>

      {/* Revealed hands at showdown */}
      {(street === 'showdown' || street === 'finished') &&
        revealedHands &&
        revealedHands.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
            {revealedHands.map((hand) => (
              <div
                key={hand.userId}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <div
                  style={{
                    fontSize: 10,
                    fontFamily: 'Syne, sans-serif',
                    color: '#a78bfa',
                    fontWeight: 600,
                    minWidth: 60,
                    textAlign: 'right',
                  }}
                >
                  {hand.handName}
                </div>
                <div style={{ display: 'flex', gap: 2 }}>
                  {hand.cards.map((card, i) => (
                    <PlayingCard
                      key={i}
                      card={card}
                      size="sm"
                      highlighted={hand.bestFive.includes(card)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
    </div>
  )
}
