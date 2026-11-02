import { cardAssetId } from '../../assets/cards/index.js'
import { CardBack } from './CardBack.js'
import { CardFaceFallback } from './CardFaceFallback.js'
import type { Card } from '../../types.js'

type CardSize = 'sm' | 'md' | 'lg'

interface PlayingCardProps {
  card: Card | null
  size?: CardSize
  highlighted?: boolean
}

const DIMENSIONS: Record<CardSize, { w: number; h: number }> = {
  // The table is the primary play surface; 35px cards were too small for
  // Telegram WebViews and made the detailed SVG faces look soft.
  sm: { w: 42, h: 62 },
  md: { w: 52, h: 78 },
  lg: { w: 70, h: 105 },
}

export function PlayingCard({ card, size = 'md', highlighted = false }: PlayingCardProps) {
  const { w, h } = DIMENSIONS[size]

  if (card === null) {
    return (
      <div
        style={{
          width: w,
          height: h,
          borderRadius: 4,
          overflow: 'hidden',
          flexShrink: 0,
          boxShadow: '0 2px 8px rgba(0,0,0,0.6)',
        }}
      >
        <CardBack width={w} height={h} />
      </div>
    )
  }

  const assetId = cardAssetId(card)
  const src = new URL(`../../assets/cards/${assetId}.svg`, import.meta.url).href

  return (
    <div
      style={{
        width: w,
        height: h,
        position: 'relative',
        borderRadius: 4,
        overflow: 'hidden',
        flexShrink: 0,
        boxShadow: highlighted
          ? '0 0 0 2px #a78bfa, 0 2px 8px rgba(0,0,0,0.6)'
          : '0 2px 8px rgba(0,0,0,0.6)',
        outline: highlighted ? '2px solid #a78bfa' : 'none',
      }}
    >
      <CardFaceFallback card={card} width={w} height={h} />
      <img
        src={src}
        alt={card}
        width={w}
        height={h}
        loading="eager"
        style={{ position: 'relative', display: 'block', width: '100%', height: '100%' }}
      />
    </div>
  )
}
