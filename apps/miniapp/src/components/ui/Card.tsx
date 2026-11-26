// Playing cards drawn in code: thick linen cardstock feel, four-colour deck,
// bespoke geometric compass card back, zero external images.
import type { Card } from '../../types.js'

export type CardSize = 'xs' | 'sm' | 'md'

/** One size system for every card on the table (5:7). */
export const CARD_DIMS: Record<CardSize, { w: number; h: number }> = {
  xs: { w: 20, h: 28 }, // an opponent's face-down cards
  sm: { w: 46, h: 64 }, // board, hands shown at showdown
  md: { w: 52, h: 72 }, // hero hole cards (slightly larger in hand)
}

export const CARD_RADIUS = 7

const RANK: Record<string, string> = { T: '10' }
export const SUIT_COLOR: Record<string, string> = { s: '#111827', h: '#e11d48', d: '#2563eb', c: '#15803d' }

/** 'Td' → { rank: '10', suit: 'd' } */
export function cardParts(card: Card): { rank: string; suit: 's' | 'h' | 'd' | 'c' } {
  const rank = card[0]!
  const suit = card[1]!
  if (!'23456789TJQKA'.includes(rank) || !'shdc'.includes(suit)) throw new Error(`Unknown card: ${card}`)
  return { rank: RANK[rank] ?? rank, suit: suit as 's' | 'h' | 'd' | 'c' }
}

/** Suit marks as vector paths: font glyphs (♥ ♦) can render as emoji on iOS. */
function Suit({ suit, size, color }: { suit: string; size: number; color?: string }) {
  const fill = color ?? SUIT_COLOR[suit]
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden style={{ display: 'block', flexShrink: 0 }}>
      {suit === 'h' && <path fill={fill} d="M12 21.3s-8.4-5.1-10.2-10.3C.6 7.4 2.9 3.6 6.8 3.6c2.2 0 3.9 1.3 5.2 3.2 1.3-1.9 3-3.2 5.2-3.2 3.9 0 6.2 3.8 5 7.4C20.4 16.2 12 21.3 12 21.3z" />}
      {suit === 'd' && <path fill={fill} d="M12 1.8 21 12l-9 10.2L3 12z" />}
      {suit === 's' && <path fill={fill} d="M12 1.8c-3.4 3.9-9.4 7.4-9.4 11.9 0 2.8 2.2 4.9 4.9 4.9 1.5 0 2.8-.6 3.6-1.6-.3 2-1.1 3.6-2.6 4.9h7c-1.5-1.3-2.3-2.9-2.6-4.9.8 1 2.1 1.6 3.6 1.6 2.7 0 4.9-2.1 4.9-4.9 0-4.5-6-8-9.4-11.9z" />}
      {suit === 'c' && (
        <g fill={fill}>
          <circle cx="12" cy="6.6" r="4.6" />
          <circle cx="6.4" cy="13.2" r="4.6" />
          <circle cx="17.6" cy="13.2" r="4.6" />
          <path d="M10.6 11h2.8l1.4 8.4c.3 1 1.2 1.8 2.6 2.2H6.6c1.4-.4 2.3-1.2 2.6-2.2z" />
        </g>
      )}
    </svg>
  )
}

const shell = (w: number, h: number): React.CSSProperties => ({
  width: w,
  height: h,
  borderRadius: CARD_RADIUS,
  boxSizing: 'border-box',
  flexShrink: 0,
  overflow: 'hidden',
  position: 'relative',
})

export function CardFace({ card, size = 'sm' }: { card: Card; size?: CardSize }) {
  const { w, h } = CARD_DIMS[size]
  const { rank, suit } = cardParts(card)
  const color = SUIT_COLOR[suit]!
  const ten = rank === '10'
  return (
    <div
      role="img"
      aria-label={card}
      style={{
        ...shell(w, h),
        background: 'linear-gradient(165deg, #ffffff 0%, #f7f8fc 58%, #e9ecf5 100%)',
        boxShadow: 'inset 0 1px 0 #ffffff, inset 0 0 0 1px rgba(15,23,42,0.10), 0 2px 0 #cbd5e1, 0 6px 14px rgba(0,0,0,0.48)',
      }}
    >
      {/* Subtle diagonal specular sheen across the cardstock */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(125deg, rgba(255,255,255,0.55) 0%, rgba(255,255,255,0) 44%)',
          pointerEvents: 'none',
        }}
      />
      <div style={{ position: 'absolute', left: w * 0.1, top: h * 0.06, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: h * 0.015 }}>
        <span style={{
          fontFamily: 'ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
          fontWeight: 800,
          fontSize: w * (ten ? 0.37 : 0.43),
          lineHeight: 1,
          letterSpacing: ten ? '-0.06em' : '-0.02em',
          color,
        }}>
          {rank}
        </span>
        <Suit suit={suit} size={w * 0.26} />
      </div>
      <div style={{ position: 'absolute', right: w * 0.09, bottom: h * 0.07 }}>
        <Suit suit={suit} size={w * 0.48} />
      </div>
    </div>
  )
}

export function CardBack({ size = 'sm' }: { size?: CardSize }) {
  const { w, h } = CARD_DIMS[size]
  const inset = Math.max(2, Math.round(w * 0.08))
  return (
    <div aria-hidden style={{
      ...shell(w, h),
      background: 'linear-gradient(180deg, #f8fafc 0%, #e2e8f0 100%)',
      boxShadow: '0 2px 0 #94a3b8, 0 5px 12px rgba(0,0,0,0.52)',
      padding: inset,
    }}>
      <div style={{
        width: '100%',
        height: '100%',
        borderRadius: Math.max(2, CARD_RADIUS - inset / 2),
        border: '1px solid rgba(252, 211, 77, 0.38)',
        position: 'relative',
        overflow: 'hidden',
        background: [
          'radial-gradient(circle at 50% 50%, rgba(245, 158, 11, 0.26) 0 18%, transparent 19%)',
          'repeating-linear-gradient(45deg, rgba(252, 211, 77, 0.11) 0 1px, transparent 1px 6px)',
          'repeating-linear-gradient(-45deg, rgba(167, 139, 250, 0.13) 0 1px, transparent 1px 6px)',
          'linear-gradient(160deg, #1e1b4b 0%, #141236 52%, #0c0a24 100%)',
        ].join(', '),
      }}>
        <div style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: Math.max(4, Math.round(w * 0.24)),
          height: Math.max(4, Math.round(w * 0.24)),
          transform: 'translate(-50%, -50%) rotate(45deg)',
          border: '1px solid rgba(252, 211, 77, 0.65)',
          background: 'rgba(124, 58, 237, 0.45)',
        }} />
      </div>
    </div>
  )
}

/** A card face up, or its back when the card is unknown. */
export function PlayingCard({ card, size = 'sm' }: { card: Card | null; size?: CardSize }) {
  return card ? <CardFace card={card} size={size} /> : <CardBack size={size} />
}
