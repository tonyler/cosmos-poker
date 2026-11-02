import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import type { ClientView } from '../../types.js'
import { PlayingCard } from '../ui/PlayingCard.js'
import { T } from '../../lib/tokens.js'

interface ShowdownPopupProps {
  view: ClientView
  awards: { userId: string; amount: number; handName?: string; reason?: string }[]
  handNumber: number
  nameMap: Record<string, string>
  seatPositions: Map<string, { x: number; y: number }>
  onDismiss: (handNumber: number) => void
}

function playerName(userId: string, nameMap: Record<string, string>): string {
  return nameMap[userId] ?? userId.slice(0, 8)
}

export function ShowdownPopup({ view, awards, handNumber, nameMap, seatPositions, onDismiss }: ShowdownPopupProps) {
  const [visible, setVisible] = useState(true)
  const overlayRef = useRef<HTMLDivElement>(null)
  const [overlaySize, setOverlaySize] = useState({ width: 0, height: 0 })

  const reducedMotion = useRef(
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  )

  const revealed = view.revealedHands ?? []
  const isFoldWin = awards.length > 0 && awards.every(a => a.reason === 'all_other_players_folded')

  const awardsByUser = awards.reduce<Record<string, number>>((acc, a) => {
    acc[a.userId] = (acc[a.userId] ?? 0) + a.amount
    return acc
  }, {})

  const winnerIds = Object.keys(awardsByUser)
  const isChop = winnerIds.length > 1

  const headline = (() => {
    if (isChop) {
      if (winnerIds.length === 2) {
        const a = playerName(winnerIds[0]!, nameMap)
        const b = playerName(winnerIds[1]!, nameMap)
        return { top: `${a} & ${b}`, sub: 'Chop' }
      }
      return { top: `${winnerIds.length}-way chop`, sub: null }
    }
    const name = playerName(winnerIds[0] ?? '', nameMap)
    if (isFoldWin) return { top: name, sub: 'wins — all other players folded' }
    const hand = revealed.find(h => h.userId === winnerIds[0])
    const awardedHandName = awards.find(a => a.userId === winnerIds[0])?.handName
    return { top: name, sub: `wins with ${hand?.handName ?? awardedHandName ?? 'best hand'}` }
  })()

  const headlineText = headline.sub ? `${headline.top} ${headline.sub}` : headline.top

  useEffect(() => {
    const remaining = view.transitionEndsAt == null
      ? 2_500
      : Math.max(350, view.transitionEndsAt - Date.now())
    const fadeDelay = Math.max(0, remaining - (reducedMotion.current ? 150 : 300))
    const fadeTimer = setTimeout(() => setVisible(false), fadeDelay)
    const dismissTimer = setTimeout(() => onDismiss(handNumber), remaining)
    return () => { clearTimeout(fadeTimer); clearTimeout(dismissTimer) }
  }, [handNumber, onDismiss, view.transitionEndsAt])

  useLayoutEffect(() => {
    if (!overlayRef.current) return
    const rect = overlayRef.current.getBoundingClientRect()
    setOverlaySize({ width: rect.width, height: rect.height })
  }, [])

  const chipTargets = winnerIds.map((userId, winnerIndex) => {
    const seatPos = seatPositions.get(userId)
    const dx = seatPos ? ((seatPos.x - 50) / 100) * overlaySize.width : 0
    const dy = seatPos ? ((seatPos.y - 53) / 100) * overlaySize.height : 0
    return { userId, dx, dy, winnerIndex }
  })

  const accentColor = isChop ? T.textPurple : T.textAmberBright

  return (
    <div
      ref={overlayRef}
      role="presentation"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 40,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        background: 'rgba(9,8,23,0.75)',
        opacity: visible ? 1 : 0,
        transition: 'opacity 0.6s',
        pointerEvents: 'none',
      }}
    >
      {/* Chip animations */}
      {!reducedMotion.current && overlaySize.width > 0 && chipTargets.map(({ userId, dx, dy, winnerIndex }) =>
        [0, 1, 2].map((chipIndex) => (
          <motion.div
            key={`chip-${userId}-${chipIndex}`}
            style={{
              position: 'absolute',
              top: '53%', left: '50%',
              marginLeft: -6, marginTop: -6,
              width: 12, height: 12,
              borderRadius: '50%',
              background: chipIndex === 1 ? '#fcd34d' : '#f59e0b',
              pointerEvents: 'none',
            }}
            initial={{ x: 0, y: 0, opacity: 0 }}
            animate={{ x: dx, y: dy, opacity: [0, 1, 1, 0] }}
            transition={{ duration: 0.75, delay: 0.8 + winnerIndex * 0.2 + chipIndex * 0.08 }}
          />
        ))
      )}

      {/* Popup — compact, content-width, not stretched */}
      <div
        role="dialog"
        aria-label={headlineText}
        aria-modal="true"
        style={{
          position: 'relative',
          zIndex: 2,
          maxWidth: '90vw',
          width: 'min(max-content, 90vw)',
          maxHeight: '85%',
          overflowY: 'auto',
          background: T.modalBg,
          border: `1px solid ${isChop ? T.border : T.borderAmber}`,
          borderRadius: 18,
          padding: '18px 20px 14px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          boxShadow: `0 8px 40px rgba(0,0,0,0.7), 0 0 28px ${isChop ? 'rgba(167,139,250,0.07)' : 'rgba(245,158,11,0.12)'}`,
          overflow: 'hidden',
        }}
      >
        {/* Top accent stripe */}
        <div style={{
          position: 'absolute',
          top: 0, left: 0, right: 0,
          height: 3,
          background: isChop
            ? `linear-gradient(90deg, ${T.purple}, #a78bfa, ${T.purple})`
            : 'linear-gradient(90deg, #f59e0b, #fcd34d, #f59e0b)',
        }} />

        {/* Headline */}
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontFamily: T.syne, fontSize: 15, fontWeight: 800, color: accentColor }}>
            {headline.top}
          </div>
          {headline.sub && (
            <div style={{ fontFamily: T.syne, fontSize: 11, fontWeight: 600, color: accentColor, opacity: 0.75, marginTop: 1 }}>
              {headline.sub}
            </div>
          )}
        </div>

        {/* Amount */}
        <div style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 16,
          justifyContent: 'center',
        }}>
          {winnerIds.map(id => (
            <div key={id} style={{ textAlign: 'center' }}>
              {isChop && (
                <div style={{ fontFamily: T.syne, fontSize: 10, color: T.textDim, marginBottom: 2 }}>
                  {playerName(id, nameMap)}
                </div>
              )}
              <div style={{
                fontFamily: T.mono,
                fontSize: 20,
                fontWeight: 700,
                color: accentColor,
                letterSpacing: '-0.02em',
              }}>
                +{awardsByUser[id]?.toLocaleString()}
              </div>
            </div>
          ))}
        </div>

        {/* Card comparison — showdown only */}
        {!isFoldWin && revealed.length > 0 && (
          <>
            <div style={{ width: '100%', height: 1, background: 'rgba(255,255,255,0.06)' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
              {revealed.map((hand) => {
                const isWinner = hand.userId in awardsByUser
                const name = playerName(hand.userId, nameMap)
                return (
                  <div key={hand.userId} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    {/* Name + hand label row */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        fontFamily: T.syne,
                        fontSize: 11,
                        fontWeight: 700,
                        color: isWinner ? T.textAmberBright : T.textMuted,
                      }}>
                        {name}
                      </span>
                      <span style={{
                        fontFamily: T.syne,
                        fontSize: 10,
                        fontWeight: 600,
                        color: isWinner ? T.textAmber : T.textDim,
                        background: isWinner ? T.bgAmber : 'rgba(255,255,255,0.04)',
                        border: `1px solid ${isWinner ? T.borderAmber : T.borderRow}`,
                        borderRadius: 5,
                        padding: '1px 6px',
                        whiteSpace: 'nowrap',
                      }}>
                        {hand.handName}
                      </span>
                    </div>
                    {/* Winning five-card composition (hole + board) */}
                    <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'center' }}>
                      {hand.bestFive.map((card, i) => {
                        return (
                          <div key={i} style={{ opacity: isWinner ? 1 : 0.55 }}>
                            <PlayingCard card={card} size="sm" highlighted={isWinner} />
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}


      </div>
    </div>
  )
}
