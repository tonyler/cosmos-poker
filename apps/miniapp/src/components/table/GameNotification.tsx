import { useState, useEffect, useRef } from 'react'
import { useStore } from '../../store/index.js'
import { PlayingCard } from '../ui/PlayingCard.js'
import { T } from '../../lib/tokens.js'

interface Notif {
  id: number
  type: 'action' | 'pot' | 'street' | 'bust'
  text: string
  subtext?: string
  winnerId?: string  // for pot: look up revealedHands at display time
}

const ACTION_LABEL: Record<string, string> = {
  fold: 'Folded', check: 'Checked', call: 'Called',
  bet: 'Bet', raise: 'Raised', allin: 'All In',
}

const STREET_LABEL: Record<string, string> = {
  flop: 'FLOP', turn: 'TURN', river: 'RIVER', showdown: 'SHOWDOWN',
}

const STREET_COLOR: Record<string, string> = {
  flop: '#818cf8', turn: '#38bdf8', river: '#34d399', showdown: '#f59e0b',
}

export function GameNotification({ nameMap }: { nameMap: Record<string, string> }) {
  const pendingEvents = useStore(s => s.pendingEvents)
  const consumeEvents = useStore(s => s.consumeEvents)
  const view = useStore(s => s.view)
  const showdownActive = useStore(s => s.showdownActive)

  const [queue, setQueue] = useState<Notif[]>([])
  const [current, setCurrent] = useState<Notif | null>(null)
  const [visible, setVisible] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimers = () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current)
    timerRef.current = null
    settleTimerRef.current = null
  }

  // The showdown popup owns this moment. Clear both displayed and queued pills
  // so a delayed action from the previous street cannot appear afterwards.
  useEffect(() => {
    if (!showdownActive) return
    clearTimers()
    setVisible(false)
    setCurrent(null)
    setQueue([])
  }, [showdownActive])

  // Consume new events → push to local queue
  useEffect(() => {
    if (pendingEvents.length === 0) return
    const events = consumeEvents()
    if (showdownActive) return
    const notifs: Notif[] = []

    for (const e of events) {
      const name = e.userId ? (nameMap[e.userId] ?? 'Player') : ''

      if (e.type === 'action') {
        const action = (e.payload.action as string) ?? ''
        const amount = e.payload.amount as number | undefined
        const label = ACTION_LABEL[action] ?? action
        notifs.push({
          id: e.seq,
          type: 'action',
          text: `${name} ${label}${amount != null ? ` ${amount.toLocaleString()}` : ''}`,
        })
      } else if (e.type === 'pot_awarded') {
        // Skip pot pill during showdown — the ShowdownPopup already shows winner + amount
        if (!showdownActive) {
          const amount = e.payload.amount as number
          notifs.push({
            id: e.seq,
            type: 'pot',
            text: `${name} wins`,
            subtext: `+${amount.toLocaleString()}`,
            winnerId: e.userId,
          })
        }
      } else if (e.type === 'street_start') {
        const street = e.payload.street as string
        // Skip SHOWDOWN street pill — the ShowdownPopup is the showdown UI
        if (street === 'showdown') continue
        const label = STREET_LABEL[street]
        if (label) notifs.push({ id: e.seq, type: 'street', text: label })
      } else if (e.type === 'player_eliminated') {
        const place = e.payload.finishPlace as number
        notifs.push({ id: e.seq, type: 'bust', text: `${name} out`, subtext: `#${place}` })
      }
    }

    if (notifs.length === 0) return

    setQueue(q => {
      const important = q.filter(n => n.type !== 'action')
      const actionNotifs = notifs.filter(n => n.type === 'action')
      const lastAction = actionNotifs[actionNotifs.length - 1]
      const nonActions = notifs.filter(n => n.type !== 'action')
      return [...important, ...(lastAction ? [lastAction] : []), ...nonActions]
    })

    // Cut short a showing action to move on faster
    if (current?.type === 'action' && timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        setVisible(false)
        settleTimerRef.current = setTimeout(() => setCurrent(null), 150)
      }, 80)
    }
  }, [pendingEvents, showdownActive, consumeEvents, nameMap, current])

  // Dequeue and display one at a time
  useEffect(() => {
    if (current || queue.length === 0) return
    const next = queue[0]!
    setQueue(q => q.slice(1))
    setCurrent(next)
    setVisible(true)

    const duration = next.type === 'pot' ? 2000 : next.type === 'action' ? 900 : next.type === 'bust' ? 2000 : 1400
    timerRef.current = setTimeout(() => {
      setVisible(false)
      settleTimerRef.current = setTimeout(() => setCurrent(null), 200)
    }, duration)
  }, [current, queue])

  useEffect(() => () => { clearTimers() }, [])

  if (!current) return null
  if (showdownActive) return null

  // Winner's revealed hand (available by the time pot notification displays)
  const winnerHand = current.winnerId
    ? view?.revealedHands?.find(h => h.userId === current.winnerId)
    : undefined

  // ── All notifications live in the top strip: safe from all seats, cards, and HUD sides ──
  const pillBase: React.CSSProperties = {
    position: 'absolute',
    top: 8,
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 30,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    background: T.pillBg,
    backdropFilter: 'blur(10px)',
    borderRadius: 20,
    padding: '5px 14px 5px 10px',
    maxWidth: '76vw',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    transition: 'opacity 0.2s',
    opacity: visible ? 1 : 0,
    boxShadow: T.shadowPill,
  }

  const accent = (color: string) => (
    <span style={{ width: 3, height: 16, borderRadius: 2, background: color, flexShrink: 0 }} />
  )

  if (current.type === 'action') {
    return (
      <div style={pillBase}>
        {accent(T.textDim)}
        <span style={{ fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: T.textSecondary }}>
          {current.text}
        </span>
      </div>
    )
  }

  if (current.type === 'street') {
    const color = STREET_COLOR[current.text.toLowerCase()] ?? T.textPurple
    return (
      <div style={{ ...pillBase, border: `1px solid ${color}40` }}>
        {accent(color)}
        <span style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color, letterSpacing: '0.04em' }}>
          {current.text}
        </span>
      </div>
    )
  }

  if (current.type === 'pot') {
    return (
      <div style={{
        ...pillBase,
        flexDirection: 'column',
        alignItems: 'flex-start',
        padding: '7px 14px 7px 10px',
        gap: 5,
        border: `1px solid ${T.borderAmber}`,
        boxShadow: '0 2px 16px rgba(245,158,11,0.15)',
        whiteSpace: 'normal',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {accent(T.textAmber)}
          <span style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: T.textAmber }}>
            {current.text}
          </span>
          {current.subtext && (
            <span style={{ fontFamily: T.mono, fontSize: 12, fontWeight: 700, color: T.textAmberBright }}>
              {current.subtext}
            </span>
          )}
          {winnerHand && (
            <span style={{ fontFamily: T.syne, fontSize: 10, fontWeight: 700, color: 'rgba(245,158,11,0.65)', letterSpacing: '0.02em' }}>
              {winnerHand.handName.toUpperCase()}
            </span>
          )}
        </div>
        {winnerHand && (
          <div style={{ display: 'flex', gap: 3, paddingLeft: 11 }}>
            {winnerHand.cards.map((card, i) => (
              <div key={i} style={{ opacity: winnerHand.bestFive.includes(card) ? 1 : 0.45 }}>
                <PlayingCard card={card} size="sm" highlighted={winnerHand.bestFive.includes(card)} />
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  // bust
  return (
    <div style={{ ...pillBase, border: `1px solid ${T.borderRed}` }}>
      {accent(T.red)}
      <span style={{ fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: T.textRed }}>
        {current.text}
      </span>
      {current.subtext && (
        <span style={{ fontFamily: T.syne, fontSize: 11, fontWeight: 600, color: T.textDim }}>
          {current.subtext}
        </span>
      )}
    </div>
  )
}
