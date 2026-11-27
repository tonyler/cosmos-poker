import { useEffect, useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { T } from '../lib/tokens.js'
import { Button } from '../components/ui/kit.js'
import { CardFace } from '../components/ui/Card.js'
import { parseHands } from '../lib/handHistory.js'
import type { Card, HandHistoryResponse } from '../types.js'
import type { HandSummary } from '../lib/handHistory.js'

// ── Sub-components ─────────────────────────────────────────────────────────────

function Cards({ cards, label }: { cards: Card[]; label: string }) {
  if (cards.length === 0) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontFamily: T.sans, fontSize: 11, fontWeight: 600, color: T.textDim, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {label}
      </span>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        {cards.map((c) => <CardFace key={c} card={c} size="xs" />)}
      </div>
    </div>
  )
}

function HandCard({ hand, nameMap }: { hand: HandSummary; nameMap: Record<string, string> }) {
  const name = (uid: string) => nameMap[uid] ?? uid.slice(0, 8)
  return (
    <div style={{
      background: T.cardBg,
      border: `1px solid ${T.border}`,
      borderRadius: 12,
      padding: '12px 14px',
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
    }}>
      <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textSecondary }}>
        Hand #{hand.handNumber}
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        {hand.myCards.length > 0 && <Cards cards={hand.myCards} label="Your cards" />}
        {hand.communityCards.length > 0 && <Cards cards={hand.communityCards} label="Board" />}
      </div>

      {hand.winners.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {hand.winners.map((w, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 600, color: T.textAmberBright }}>
                {name(w.userId)}
              </span>
              <span style={{ fontFamily: T.mono, fontSize: 12, color: T.textAmber }}>
                won {w.amount.toLocaleString('en-US')}
              </span>
              {w.handName && (
                <span style={{ fontFamily: T.sans, fontSize: 11, color: T.textMuted }}>
                  · {w.handName}
                </span>
              )}
              {!w.handName && w.reason === 'all_other_players_folded' && (
                <span style={{ fontFamily: T.sans, fontSize: 11, color: T.textMuted }}>
                  · all folded
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {hand.eliminations.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {hand.eliminations.map((el) => (
            <span key={el.userId} style={{
              fontFamily: T.sans,
              fontSize: 11,
              fontWeight: 600,
              color: T.textRed,
              background: T.bgRed,
              borderRadius: 6,
              padding: '2px 7px',
            }}>
              {name(el.userId)} out #{el.place}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Screen ─────────────────────────────────────────────────────────────────────

export function HandHistory() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)
  const myUserId = useStore((s) => s.view?.myUserId)
  const nameMap = useStore((s) => s.nameMap)
  const setScreen = useStore((s) => s.setScreen)

  const [data, setData] = useState<HandHistoryResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  useEffect(() => {
    if (!sngId || !UUID_RE.test(sngId)) return
    setLoading(true)
    setError(null)
    api.handHistory(token, sngId)
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [token, sngId])

  const hands = data && myUserId ? parseHands(data.events, myUserId) : []

  return (
    <div style={{
      height: '100%',
      boxSizing: 'border-box',
      overflowY: 'auto',
      display: 'flex',
      flexDirection: 'column',
      background: T.base,
      paddingBottom: 'max(24px, calc(env(safe-area-inset-bottom) + 16px))',
    }}>
      {/* Header */}
      <div style={{
        position: 'sticky',
        top: 0,
        zIndex: 10,
        background: T.base,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '14px 16px 10px',
        borderBottom: `1px solid ${T.border}`,
      }}>
        <button
          onClick={() => setScreen('result')}
          aria-label="Back to results"
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: 4,
            color: T.textSecondary,
            fontSize: 20,
            lineHeight: 1,
            flexShrink: 0,
          }}
        >
          ←
        </button>
        <span style={{ fontFamily: T.syne, fontSize: 17, fontWeight: 700, color: T.textPrimary }}>
          Hand History
        </span>
      </div>

      <div style={{ flex: 1, padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {loading && (
          <div style={{ textAlign: 'center', padding: 32, color: T.textMuted, fontFamily: T.sans, fontSize: 14 }}>
            Loading…
          </div>
        )}
        {error && (
          <div style={{ textAlign: 'center', padding: 32, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
            <span style={{ color: T.textRed, fontFamily: T.sans, fontSize: 14 }}>{error}</span>
            <Button onClick={() => setScreen('result')}>Back to results</Button>
          </div>
        )}
        {!loading && !error && hands.length === 0 && (
          <div style={{ textAlign: 'center', padding: 32, color: T.textMuted, fontFamily: T.sans, fontSize: 14 }}>
            No hands found.
          </div>
        )}
        {hands.map((hand) => (
          <HandCard key={hand.handNumber} hand={hand} nameMap={nameMap} />
        ))}
      </div>
    </div>
  )
}
