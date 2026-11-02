/**
 * FlippingCard — 3D card reveal animation using framer-motion.
 *
 * Shows card back, then flips cleanly to its face with a staggered delay.
 * When shouldAnimate=false (existing cards, reconnect), renders instantly face-up
 * via the plain PlayingCard to avoid re-triggering the animation.
 */
import { motion } from 'framer-motion'
import { useEffect, useState } from 'react'
import type { Card } from '../../types.js'
import { PlayingCard } from './PlayingCard.js'
import { CardBack } from './CardBack.js'
import { CardFaceFallback } from './CardFaceFallback.js'
import { cardAssetId } from '../../assets/cards/index.js'

type CardSize = 'sm' | 'md' | 'lg'

const DIMS: Record<CardSize, { w: number; h: number }> = {
  sm: { w: 42, h: 62 },
  md: { w: 52, h: 78 },
  lg: { w: 70, h: 105 },
}

interface FlippingCardProps {
  card: Card | null
  size?: CardSize
  highlighted?: boolean
  /** true = play the flip-in animation on mount */
  shouldAnimate?: boolean
  /** stagger delay in ms */
  delayMs?: number
}

export function FlippingCard({
  card,
  size = 'sm',
  highlighted = false,
  shouldAnimate = false,
  delayMs = 0,
}: FlippingCardProps) {
  const [faceReady, setFaceReady] = useState(false)

  const assetId = card === null ? null : cardAssetId(card)
  const src = assetId === null
    ? null
    : new URL(`../../assets/cards/${assetId}.svg`, import.meta.url).href

  // Do not expose the text-only fallback during a flip. On a cold cache it
  // briefly showed (for example) "Q" before the SVG painted, which looked like
  // the card was being revealed twice. Keep the back visible until its artwork
  // is decoded, then start the flip.
  useEffect(() => {
    if (!shouldAnimate || src === null) {
      setFaceReady(false)
      return
    }

    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (!cancelled) setFaceReady(true)
    }
    image.onerror = () => {
      // The fallback still gives the player a usable card if an asset is absent.
      if (!cancelled) setFaceReady(true)
    }
    image.src = src

    return () => { cancelled = true }
  }, [shouldAnimate, src])

  // No animation needed (existing card or face-down placeholder)
  if (!shouldAnimate || card === null) {
    return <PlayingCard card={card} size={size} highlighted={highlighted} />
  }

  const { w, h } = DIMS[size]
  const d = delayMs / 1000

  return (
    <div style={{ width: w, height: h, flexShrink: 0, position: 'relative', perspective: 500 }}>
      <motion.div
        initial={{ rotateY: 180, y: 4, scale: 0.97, opacity: 0 }}
        animate={faceReady
          ? { rotateY: 0, y: 0, scale: 1, opacity: 1 }
          : { rotateY: 180, y: 4, scale: 0.97, opacity: 1 }}
        transition={{
          rotateY: { duration: 0.42, delay: d, ease: [0.22, 0.61, 0.36, 1] },
          y: { duration: 0.32, delay: d, ease: 'easeOut' },
          scale: { duration: 0.32, delay: d, ease: 'easeOut' },
          opacity: { duration: 0.16, delay: d, ease: 'easeOut' },
        }}
        style={{
          width: w,
          height: h,
          position: 'relative',
          transformStyle: faceReady ? 'flat' : 'preserve-3d',
          transformOrigin: 'center center',
        }}
      >
        {/* ── Back face ── visible at rotateY=180 (initial state) */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
            // Rotated 180° on itself so it faces "outward" when the container is at rotateY(180)
            transform: 'rotateY(180deg)',
            borderRadius: 4,
            overflow: 'hidden',
            boxShadow: '0 3px 10px rgba(0,0,0,0.7)',
          }}
        >
          <CardBack width={w} height={h} />
        </div>

        {/* ── Front face ── visible at rotateY=0 (final state) */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
            borderRadius: 4,
            overflow: 'hidden',
            boxShadow: highlighted
              ? '0 0 0 2px #a78bfa, 0 3px 12px rgba(0,0,0,0.8)'
              : '0 3px 12px rgba(0,0,0,0.8)',
          }}
        >
          {faceReady ? (
            <>
              <CardFaceFallback card={card} width={w} height={h} />
              <img
                src={src!}
                alt={card}
                width={w}
                height={h}
                loading="eager"
                style={{ position: 'relative', display: 'block', width: '100%', height: '100%' }}
              />
            </>
          ) : (
            <CardBack width={w} height={h} />
          )}
        </div>
      </motion.div>

    </div>
  )
}
