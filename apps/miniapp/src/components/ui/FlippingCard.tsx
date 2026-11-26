/**
 * A table card that can be dealt in, turned over in 3D (rotateY), and lifted
 * or dimmed at showdown. Only animates transform and opacity for 60 fps.
 */
import { motion } from 'framer-motion'
import type { Card } from '../../types.js'
import { CARD_DIMS, CARD_RADIUS, CardBack, CardFace, PlayingCard, type CardSize } from './Card.js'
import { EASE_OUT, MS, sec } from '../../lib/motion.js'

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
  /** winning card: lifts and glows gold */
  highlighted?: boolean
  /** not part of the winning hand: fades back */
  dim?: boolean
  /** ms before highlight/dim take effect */
  emphasisMs?: number
}

const face: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  backfaceVisibility: 'hidden',
  WebkitBackfaceVisibility: 'hidden',
}

export function FlippingCard({ card, size = 'sm', appearMs, flipMs, from, highlighted = false, dim = false, emphasisMs = 0 }: FlippingCardProps) {
  const { w, h } = CARD_DIMS[size]
  const willFlip = flipMs !== undefined && card !== null
  const dealt = appearMs !== undefined

  const body = !dealt && !willFlip ? <PlayingCard card={card} size={size} /> : (
    <motion.div
      initial={dealt ? { opacity: 0, x: from?.x ?? 0, y: from?.y ?? -10, rotate: from?.rotate ?? 0, scale: 0.88 } : false}
      animate={{ opacity: 1, x: 0, y: 0, rotate: 0, scale: 1 }}
      transition={{ delay: sec(appearMs ?? 0), duration: sec(MS.dealFlight), ease: EASE_OUT }}
      style={{ width: w, height: h, perspective: 700 }}
    >
      {willFlip ? (
        <motion.div
          initial={{ rotateY: 180 }}
          animate={{ rotateY: 0 }}
          transition={{ delay: sec(flipMs ?? 0), type: 'spring', stiffness: 320, damping: 28 }}
          style={{ width: w, height: h, position: 'relative', transformStyle: 'preserve-3d' }}
        >
          <div style={{ ...face, transform: 'rotateY(180deg)' }}><CardBack size={size} /></div>
          <div style={face}><CardFace card={card!} size={size} /></div>
        </motion.div>
      ) : <PlayingCard card={card} size={size} />}
    </motion.div>
  )

  return (
    <motion.div
      initial={emphasisMs > 0 ? { y: 0, opacity: 1 } : false}
      animate={{ y: highlighted ? -7 : 0, opacity: dim ? 0.36 : 1 }}
      transition={{ delay: sec(emphasisMs), type: 'spring', stiffness: 420, damping: 28 }}
      style={{ width: w, height: h, flexShrink: 0, borderRadius: CARD_RADIUS, position: 'relative' }}
    >
      {body}
      {/* Static gold rim glow fades in via opacity only (no box-shadow animation) */}
      <motion.div
        aria-hidden
        initial={{ opacity: 0 }}
        animate={{ opacity: highlighted ? 1 : 0 }}
        transition={{ delay: sec(emphasisMs), duration: 0.2 }}
        style={{
          position: 'absolute',
          inset: -1,
          borderRadius: CARD_RADIUS + 1,
          pointerEvents: 'none',
          boxShadow: '0 0 0 2px #fcd34d, 0 8px 20px rgba(245, 158, 11, 0.48)',
        }}
      />
    </motion.div>
  )
}
