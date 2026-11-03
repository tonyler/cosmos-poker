/**
 * A table card that can be dealt in, turned over, and lifted or dimmed at
 * showdown, each on its own delay (from the table director's cue).
 *
 * Without delays it renders a plain, static card, so reconnects and existing
 * cards never replay an animation.
 */
import { motion } from 'framer-motion'
import type { Card } from '../../types.js'
import { CARD_DIMS, CARD_RADIUS, CardBack, CardFace, PlayingCard, type CardSize } from './Card.js'
import { EASE_OUT, MS, sec } from '../../lib/motion.js'

export { CARD_DIMS }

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

const CALM = '0 0 0 0px rgba(252,211,77,0), 0 0 0 rgba(0,0,0,0)'
const GLOW = '0 0 0 2px rgba(252,211,77,1), 0 6px 16px rgba(245,158,11,0.45)'
const face: React.CSSProperties = { position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }

export function FlippingCard({ card, size = 'sm', appearMs, flipMs, from, highlighted = false, dim = false, emphasisMs = 0 }: FlippingCardProps) {
  const { w, h } = CARD_DIMS[size]
  const willFlip = flipMs !== undefined && card !== null
  const dealt = appearMs !== undefined

  const body = !dealt && !willFlip ? <PlayingCard card={card} size={size} /> : (
    <motion.div
      initial={dealt ? { opacity: 0, x: from?.x ?? 0, y: from?.y ?? -8, rotate: from?.rotate ?? 0, scale: 0.9 } : false}
      animate={{ opacity: 1, x: 0, y: 0, rotate: 0, scale: 1 }}
      transition={{ delay: sec(appearMs ?? 0), duration: sec(MS.dealFlight), ease: EASE_OUT }}
      style={{ width: w, height: h, perspective: 600 }}
    >
      {willFlip ? (
        <motion.div
          initial={{ rotateY: 180 }}
          animate={{ rotateY: 0 }}
          transition={{ delay: sec(flipMs ?? 0), duration: sec(MS.flip), ease: EASE_OUT }}
          style={{ width: w, height: h, position: 'relative', transformStyle: 'preserve-3d' }}
        >
          <div style={{ ...face, transform: 'rotateY(180deg)' }}><CardBack size={size} /></div>
          <div style={face}><CardFace card={card!} size={size} /></div>
        </motion.div>
      ) : <PlayingCard card={card} size={size} />}
    </motion.div>
  )

  // Lift/dim with framer, so the delay also applies to a card that mounts
  // already marked (CSS transition delays only apply to changes).
  return (
    <motion.div
      initial={emphasisMs > 0 ? { y: 0, opacity: 1, boxShadow: CALM } : false}
      animate={{ y: highlighted ? -5 : 0, opacity: dim ? 0.38 : 1, boxShadow: highlighted ? GLOW : CALM }}
      transition={{ delay: sec(emphasisMs), duration: 0.28, ease: EASE_OUT }}
      style={{ width: w, height: h, flexShrink: 0, borderRadius: CARD_RADIUS }}
    >
      {body}
    </motion.div>
  )
}
