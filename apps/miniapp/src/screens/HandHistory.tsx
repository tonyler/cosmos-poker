import { useEffect, useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { BackHeader } from '../lounge/ui.js'
import { CardFace } from '../components/ui/Card.js'
import { parseHands } from '../lib/handHistory.js'
import type { Card, HandHistoryResponse } from '../types.js'
import type { HandSummary } from '../lib/handHistory.js'

// ── Sub-components ─────────────────────────────────────────────────────────────

function Cards({ cards, label, mine }: { cards: Card[]; label: string; mine?: boolean }) {
  if (cards.length === 0) return null
  return (
    <span role="group" aria-label={label} data-mine={mine || undefined}>
      {cards.map((c) => <CardFace key={c} card={c} size="xs" />)}
    </span>
  )
}

function HandCard({ hand, nameMap }: { hand: HandSummary; nameMap: Record<string, string> }) {
  const name = (uid: string) => nameMap[uid] ?? uid.slice(0, 8)
  return (
    <li className="lg-hand">
      <div className="lg-hand-top">
        <b>#{hand.handNumber}</b>
        {hand.eliminations.map((el) => (
          <span key={el.userId} className="lg-chip lg-chip--coral">{name(el.userId)} out #{el.place}</span>
        ))}
      </div>

      <div className="lg-hand-cards">
        <Cards cards={hand.myCards} label="Your cards" mine />
        <Cards cards={hand.communityCards} label="Board" />
      </div>

      {hand.winners.map((w, i) => (
        <div key={i} className="lg-hand-win">
          <span>{name(w.userId)}</span>
          {w.handName && <span className="lg-chip">{w.handName}</span>}
          {!w.handName && w.reason === 'all_other_players_folded' && <span className="lg-chip">All folded</span>}
          <em>+{w.amount.toLocaleString('en-US')}</em>
        </div>
      ))}
    </li>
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
    <div className="lg lg-page" data-screen="hand-history">
      <BackHeader title="Hand history" onBack={() => setScreen('result')} />
      <div className="lg-body">
        <div className="lg-col">
          {loading && <p className="lg-status" role="status">Loading…</p>}
          {error && <p className="lg-error" role="alert">{error}</p>}
          {!loading && !error && hands.length === 0 && <p className="lg-status">No hands yet</p>}
          <ul className="lg-list">
            {hands.map((hand) => <HandCard key={hand.handNumber} hand={hand} nameMap={nameMap} />)}
          </ul>
        </div>
      </div>
    </div>
  )
}
