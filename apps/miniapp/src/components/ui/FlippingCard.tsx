/**
 * A table card that can be dealt in, turned over in 3D (rotateY) with a
 * specular gloss sweep, and lifted or dimmed at showdown. Only animates
 * transform and opacity for 60 fps and respects prefers-reduced-motion.
 */
import { motion, useReducedMotion } from 'framer-motion'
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
  const reduce = useReducedMotion()
  const willFlip = !reduce && flipMs !== undefined && card !== null
  const dealt = !reduce && appearMs !== undefined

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
          <div style={{ ...face, overflow: 'hidden', borderRadius: CARD_RADIUS }}>
            <CardFace card={card!} size={size} />
            {/* Specular flip sheen (pure transform + opacity) */}
            <motion.div
              aria-hidden
              initial={{ x: -w * 1.4, opacity: 0 }}
              animate={{ x: w * 1.4, opacity: [0, 0.55, 0] }}
              transition={{ delay: sec((flipMs ?? 0) + 90), duration: 0.32, ease: 'easeOut' }}
              style={{
                position: 'absolute',
                inset: '-20% 0',
                width: '55%',
                background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.65), transparent)',
                transform: 'skewX(-20deg)',
                pointerEvents: 'none',
              }}
            />
          </div>
        </motion.div>
      ) : <PlayingCard card={card} size={size} />}
    </motion.div>
  )

  return (
    <motion.div
      initial={!reduce && emphasisMs > 0 ? { y: 0, opacity: 1 } : false}
      animate={{ y: !reduce && highlighted ? -7 : 0, opacity: dim ? 0.36 : 1 }}
      transition={reduce ? { duration: 0 } : { delay: sec(emphasisMs), type: 'spring', stiffness: 420, damping: 28 }}
      style={{ width: w, height: h, flexShrink: 0, borderRadius: CARD_RADIUS, position: 'relative' }}
    >
      {body}
      {/* Static gold rim glow fades in via opacity only (no box-shadow animation) */}
      <motion.div
        aria-hidden
        initial={{ opacity: 0 }}
        animate={{ opacity: highlighted ? 1 : 0 }}
        transition={reduce ? { duration: 0 } : { delay: sec(emphasisMs), duration: 0.2 }}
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
