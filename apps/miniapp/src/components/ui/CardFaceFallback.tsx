import type { Card } from '../../types.js'

interface CardFaceFallbackProps {
  card: Card
  width: number
  height: number
}

const SUIT_GLYPH: Record<string, string> = { h: '♥', d: '♦', c: '♣', s: '♠' }
const RED_SUITS = new Set(['h', 'd'])

/** A zero-network face shown beneath the full SVG while it loads. */
export function CardFaceFallback({ card, width, height }: CardFaceFallbackProps) {
  const rank = card[0]!
  const suitCode = card[1]!
  const suit = SUIT_GLYPH[suitCode] ?? ''
  const color = RED_SUITS.has(suitCode) ? '#dc2626' : '#111827'
  const cornerSize = Math.max(11, Math.round(width * 0.32))

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute', inset: 0, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
        justifyContent: 'space-between', padding: Math.max(3, Math.round(width * 0.09)), color,
        background: '#fffef3', border: '1px solid #d1d5db', borderRadius: 4, fontFamily: 'Georgia, serif',
        fontWeight: 700, fontSize: cornerSize, lineHeight: 0.8,
      }}
    >
      <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', alignSelf: 'flex-start' }}>
        <span>{rank}</span><span>{suit}</span>
      </span>
      <span style={{ alignSelf: 'center', fontSize: Math.max(20, Math.round(height * 0.44)), lineHeight: 0.7 }}>{suit}</span>
      <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', alignSelf: 'flex-end', transform: 'rotate(180deg)' }}>
        <span>{rank}</span><span>{suit}</span>
      </span>
    </div>
  )
}
