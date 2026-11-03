/**
 * A table card that can be dealt in, turned over, and lifted or dimmed at
 * showdown, each on its own delay (from the table director's cue).
 *
 * Without delays it renders a plain, static card, so reconnects and existing
 * cards never replay an animation.
 */
import { motion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import type { Card } from '../../types.js'
import { PlayingCard } from './PlayingCard.js'
import { CardBack } from './CardBack.js'
import { CardFaceFallback } from './CardFaceFallback.js'
import { cardAssetId } from '../../assets/cards/index.js'
import { EASE_OUT, MS, sec } from '../../lib/motion.js'

type CardSize = 'xs' | 'sm' | 'md' | 'lg'

export const CARD_DIMS: Record<CardSize, { w: number; h: number }> = {
  xs: { w: 22, h: 32 },
  sm: { w: 42, h: 62 },
  md: { w: 52, h: 78 },
  lg: { w: 70, h: 105 },
}

interface FlippingCardProps {
  /** null = face down */
  card: Card | null
  size?: CardSize
  /** ms after mount until the card arrives (dealt); omit if already there */
  appearMs?: number
  /** ms after mount until a face-down card turns face up; omit to show it face up now */
  flipMs?: number
  /** where it is dealt from, relative to its resting place (px) */
  from?: { x: number; y: number; rotate?: number }
  /** winning card: lifts and glows */
  highlighted?: boolean
  /** not part of the winning hand: fades back */
  dim?: boolean
  /** ms before highlight/dim take effect */
  emphasisMs?: number
}

const srcFor = (card: Card) => new URL(`../../assets/cards/${cardAssetId(card)}.svg`, import.meta.url).href

export function FlippingCard({ card, size = 'sm', appearMs, flipMs, from, highlighted = false, dim = false, emphasisMs = 0 }: FlippingCardProps) {
  const { w, h } = CARD_DIMS[size]
  const willFlip = flipMs !== undefined && card !== null
  const mountedAt = useRef(performance.now())
  const [flipAfter, setFlipAfter] = useState<number | null>(null)

  // Turn only once the face artwork is decoded, so the card never shows a
  // text placeholder mid-turn. If it decodes late, turn as soon as it can.
  useEffect(() => {
    if (!willFlip || !card) return
    let cancelled = false
    const img = new Image()
    const ready = () => {
      if (cancelled) return
      const elapsed = performance.now() - mountedAt.current
      setFlipAfter(Math.max(0, (flipMs ?? 0) - elapsed))
    }
    img.onload = ready
    img.onerror = ready
    img.src = srcFor(card)
    return () => { cancelled = true }
  }, [willFlip, card, flipMs])

  // Lift/dim with framer, so the delay also applies to a card that mounts
  // already marked (CSS transition delays only apply to changes).
  const calm = { y: 0, opacity: 1, boxShadow: '0 0 0 0px rgba(252,211,77,0), 0 0 0 rgba(0,0,0,0)' }
  const target = {
    y: highlighted ? -5 : 0,
    opacity: dim ? 0.38 : 1,
    boxShadow: highlighted ? '0 0 0 2px rgba(252,211,77,1), 0 6px 16px rgba(245,158,11,0.45)' : calm.boxShadow,
  }
  // A function, not a component: a component defined here would remount the card on every render.
  const wrap = (children: React.ReactNode) => (
    <motion.div
      initial={emphasisMs > 0 ? calm : false}
      animate={target}
      transition={{ delay: sec(emphasisMs), duration: 0.28, ease: EASE_OUT }}
      style={{ width: w, height: h, flexShrink: 0, borderRadius: 4 }}
    >
      {children}
    </motion.div>
  )

  const dealt = appearMs !== undefined
  // xs is only ever a face-down mini card at an opponent's seat
  const face = card === null || size === 'xs' ? <CardBack width={w} height={h} /> : <PlayingCard card={card} size={size} />

  if (!dealt && !willFlip) {
    return wrap(face)
  }

  return wrap(
      <motion.div
        initial={dealt ? { opacity: 0, x: from?.x ?? 0, y: from?.y ?? -8, rotate: from?.rotate ?? 0, scale: 0.9 } : false}
        animate={{ opacity: 1, x: 0, y: 0, rotate: 0, scale: 1 }}
        transition={{ delay: sec(appearMs ?? 0), duration: sec(MS.dealFlight), ease: EASE_OUT }}
        style={{ width: w, height: h, perspective: 600 }}
      >
        {willFlip ? (
          <motion.div
            initial={{ rotateY: 180 }}
            animate={{ rotateY: flipAfter === null ? 180 : 0 }}
            transition={{ delay: sec(flipAfter ?? 0), duration: sec(MS.flip), ease: EASE_OUT }}
            style={{ width: w, height: h, position: 'relative', transformStyle: 'preserve-3d' }}
          >
            <div style={{ position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden', transform: 'rotateY(180deg)', borderRadius: 4, overflow: 'hidden', boxShadow: '0 2px 8px rgba(0,0,0,0.6)' }}>
              <CardBack width={w} height={h} />
            </div>
            <div style={{ position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden', borderRadius: 4, overflow: 'hidden', boxShadow: '0 2px 8px rgba(0,0,0,0.6)' }}>
              {flipAfter === null ? <CardBack width={w} height={h} /> : (
                <div style={{ position: 'relative', width: w, height: h }}>
                  <CardFaceFallback card={card!} width={w} height={h} />
                  <img src={srcFor(card!)} alt={card!} width={w} height={h} style={{ position: 'relative', display: 'block', width: '100%', height: '100%' }} />
                </div>
              )}
            </div>
          </motion.div>
        ) : face}
      </motion.div>,
  )
}
