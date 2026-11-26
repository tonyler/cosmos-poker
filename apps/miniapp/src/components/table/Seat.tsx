import { useId, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { ClientPlayerView, ClientView, RevealedHand } from '../../types.js'
import { CardFace } from '../ui/Card.js'
import { FlippingCard } from '../ui/FlippingCard.js'
import { AnimatedNumber } from '../ui/AnimatedNumber.js'
import { TimerRing } from './TimerRing.js'
import { MY_SEAT_BOX, SEAT_BOX } from './geometry.js'
import { EASE_IN_OUT, MS, sec } from '../../lib/motion.js'
import { T } from '../../lib/tokens.js'

/** Per-seat timing from the director's cue. Absent fields mean "now". */
export interface SeatCue {
  dealt?: [number, number]
  flip?: number
  reveal?: number
  stack?: number
  emphasis?: number
}

interface SeatProps {
  player: ClientPlayerView
  isMe: boolean
  view: ClientView
  nameMap: Record<string, string>
  photoUrl?: string | null
  revealedHand?: RevealedHand
  isWinner?: boolean
  settled?: boolean
  cue?: SeatCue
  muck?: { x: number; y: number }
  handAt?: { x: number; y: number }
}

const AVATAR = 34
const RING = AVATAR + 10

function initials(name: string): string {
  return name.split(/[\s_-]+/).filter(Boolean).map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?'
}

/** Deterministic jewel-toned medallion gradients (replaces robohash.org). */
const MEDALLIONS = [
  'linear-gradient(135deg, #4338ca 0%, #1e1b4b 100%)',
  'linear-gradient(135deg, #0f766e 0%, #134e4a 100%)',
  'linear-gradient(135deg, #9d174d 0%, #500724 100%)',
  'linear-gradient(135deg, #b45309 0%, #451a03 100%)',
  'linear-gradient(135deg, #1d4ed8 0%, #172554 100%)',
  'linear-gradient(135deg, #6d28d9 0%, #2e1065 100%)',
  'linear-gradient(135deg, #047857 0%, #064e3b 100%)',
  'linear-gradient(135deg, #475569 0%, #0f172a 100%)',
] as const

export function medallionGradient(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return MEDALLIONS[h % MEDALLIONS.length]!
}

interface Badge { label: string; bg: string; color: string; border: string }

const MUTED: Omit<Badge, 'label'> = { bg: T.surfaceRaised, color: T.textMuted, border: T.border }
const GREEN: Omit<Badge, 'label'> = { bg: T.bgGreen, color: T.textGreen, border: 'rgba(52, 211, 153, 0.35)' }
const PURPLE: Omit<Badge, 'label'> = { bg: T.bgPurple, color: T.textPurple, border: T.borderStrong }
const AMBER: Omit<Badge, 'label'> = { bg: T.bgAmber, color: T.textAmberBright, border: T.borderAmber }

function actionBadge(player: ClientPlayerView, isActing: boolean): Badge | null {
  if (player.status === 'eliminated') return player.finishPlace === 1 ? null : { label: 'Busted', ...MUTED }
  if (player.status === 'folded') return { label: 'Folded', ...MUTED }
  if (player.status === 'allin' && !player.lastAction) return { label: 'All-In', ...AMBER }
  if (isActing) return null
  switch (player.lastAction?.type) {
    case 'fold':  return { label: 'Folded', ...MUTED }
    case 'check': return { label: 'Check', ...GREEN }
    case 'call':  return { label: 'Call', ...GREEN }
    case 'bet':   return { label: 'Bet', ...PURPLE }
    case 'raise': return { label: 'Raise', ...PURPLE }
    case 'allin': return { label: 'All-In', ...AMBER }
    default: return null
  }
}

export function Seat({ player, isMe, view, nameMap, photoUrl = null, revealedHand, isWinner, settled = false, cue = {}, muck = { x: 0, y: -60 }, handAt = { x: 0, y: 90 } }: SeatProps) {
  const name = nameMap[player.userId] ?? player.userId.slice(0, 8)
  const isActing = view.actingUserId === player.userId
  const out = player.status === 'eliminated' && player.finishPlace !== 1
  const folded = player.status === 'folded'
  const hand = `${view.sngId}:${view.handNumber}`
  const cardsId = useId()
  const [peek, setPeek] = useState<{ hand: string; mode: 'hover' | 'pinned' } | null>(null)
  const canPeek = isMe && folded && view.myHoleCards.length > 0
  const peekMode = canPeek && peek?.hand === hand ? peek.mode : null
  const showdown = Boolean(view.revealedHands?.length)
  const emphasisMs = cue.emphasis ?? 0
  const box = isMe ? MY_SEAT_BOX : SEAT_BOX

  const badge: Badge | null = showdown && !folded && !out
    ? (revealedHand ? { label: revealedHand.handName, ...(isWinner ? AMBER : MUTED) } : null)
    : actionBadge(player, isActing)
  const badgeDelay = showdown && revealedHand ? (cue.reveal ?? cue.emphasis ?? 0) + MS.flip * 0.6 : 0

  const myCards = isMe && !folded && (!out || revealedHand) ? view.myHoleCards : []
  const backs = !isMe && !revealedHand && !out && !folded
  const best = new Set(revealedHand?.bestFive ?? [])
  const mucked = { opacity: 0, x: muck.x * 0.45, y: muck.y * 0.45, rotate: 22, scale: 0.72, transition: { duration: sec(320), ease: EASE_IN_OUT } }
  const emphasis = (card: string) => ({
    highlighted: settled && Boolean(revealedHand) && Boolean(isWinner) && best.has(card),
    dim: settled && Boolean(revealedHand) && (!isWinner || !best.has(card)),
    emphasisMs,
  })
  const avatar = (
    <span style={{
      width: AVATAR,
      height: AVATAR,
      borderRadius: '50%',
      background: isMe ? 'linear-gradient(135deg, #7c3aed 0%, #4338ca 100%)' : medallionGradient(player.userId),
      boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.3), 0 2px 6px rgba(0,0,0,0.45)',
      border: `1px solid ${T.highlightEdge}`,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontSize: 12,
      fontWeight: 700,
      letterSpacing: '0.02em',
      color: T.textPrimary,
      fontFamily: T.sans,
      overflow: 'hidden',
    }}>
      {photoUrl ? (
        <img src={photoUrl} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
      ) : initials(name)}
    </span>
  )

  return (
    <div
      data-testid="seat"
      style={{
        position: 'relative',
        width: box.w,
        height: box.h,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 2,
        padding: '6px 6px 0',
        opacity: out ? 0.4 : folded && !peekMode ? 0.55 : 1,
        transition: `opacity 0.25s ease ${emphasisMs}ms`,
        background: isWinner ? T.seatWinnerBg : isActing ? T.seatActingBg : isMe ? T.seatMeBg : T.seatBg,
        border: isWinner
          ? `1.5px solid ${T.amber}`
          : isActing
            ? `1.5px solid ${T.purple}`
            : isMe
              ? `1px solid ${T.borderStrong}`
              : `1px solid ${T.border}`,
        borderRadius: 16,
        boxShadow: isWinner
          ? `${T.shadowWinner}, inset 0 1px 0 ${T.highlightEdge}`
          : isActing
            ? `${T.shadowTurn}, inset 0 1px 0 ${T.highlightEdge}`
            : `0 8px 20px rgba(0, 0, 0, 0.52), inset 0 1px 0 ${T.highlightEdge}`,
      }}
    >
      <div style={{ position: 'relative', width: RING, height: RING, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {isActing && (
          <div style={{ position: 'absolute', inset: 0 }}>
            <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={RING} showSeconds={false} />
          </div>
        )}
        {canPeek ? (
          <button
            type="button"
            aria-label="View folded cards"
            title="View folded cards"
            aria-controls={cardsId}
            aria-expanded={Boolean(peekMode)}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse' && peekMode !== 'pinned') setPeek({ hand, mode: 'hover' })
            }}
            onPointerLeave={() => { if (peekMode === 'hover') setPeek(null) }}
            onClick={() => setPeek(peekMode === 'pinned' ? null : { hand, mode: 'pinned' })}
            onBlur={() => setPeek(null)}
            onKeyDown={(event) => { if (event.key === 'Escape') setPeek(null) }}
            style={{
              width: RING, height: RING, padding: 0, flexShrink: 0,
              borderRadius: '50%', border: `1px solid ${T.borderStrong}`,
              background: peekMode ? T.bgPurple : 'transparent',
              display: 'grid', placeItems: 'center', cursor: 'pointer',
            }}
          >
            {avatar}
          </button>
        ) : avatar}

        {/* Opponent's two hole cards fanned beside the medallion */}
        <AnimatePresence>
          {backs && [0, 1].map((i) => (
            <motion.div
              key={`${view.handNumber}-back-${i}`}
              exit={mucked}
              style={{ position: 'absolute', left: -17 + i * 7, top: 9, rotate: i === 0 ? -9 : 6, transformOrigin: '50% 100%', zIndex: 1 }}
            >
              <FlippingCard card={null} size="xs" {...(cue.dealt ? { appearMs: cue.dealt[i], from: { x: 0, y: -4 } } : {})} />
            </motion.div>
          ))}
        </AnimatePresence>

        {/* 3D ceramic Dealer puck (D) or compact SB/BB pill */}
        {player.role === 'btn' && (
          <div
            aria-label="Dealer"
            style={{
              position: 'absolute',
              top: -2,
              right: -11,
              width: 20,
              height: 20,
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: T.btnBg,
              border: `1px solid ${T.textAmberBright}`,
              boxShadow: 'inset 0 0 0 2px rgba(255,255,255,0.45), 0 2px 6px rgba(0,0,0,0.65)',
              color: T.btnText,
              fontSize: 10,
              lineHeight: 1,
              fontWeight: 800,
              fontFamily: T.sans,
              zIndex: 2,
            }}
          >
            D
          </div>
        )}
        {(player.role === 'sb' || player.role === 'bb') && (
          <div style={{
            position: 'absolute',
            top: -1,
            right: -12,
            height: 17,
            minWidth: 22,
            padding: '0 4px',
            borderRadius: 9,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: player.role === 'sb' ? T.sbBg : T.bbBg,
            border: `1px solid ${player.role === 'sb' ? T.sbBorder : T.bbBorder}`,
            boxShadow: '0 2px 6px rgba(0,0,0,0.6)',
            color: player.role === 'sb' ? T.sbText : T.bbText,
            fontSize: 9,
            lineHeight: 1,
            fontWeight: 700,
            fontFamily: T.mono,
            letterSpacing: '0.02em',
            zIndex: 2,
          }}>
            {player.role.toUpperCase()}
          </div>
        )}
      </div>

      <div style={{
        width: '100%',
        textAlign: 'center',
        fontSize: 11,
        lineHeight: '14px',
        fontFamily: T.sans,
        fontWeight: 600,
        color: isActing ? T.textPrimary : T.textSecondary,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}>
        {name}
      </div>

      <div data-testid="seat-stack" style={{
        fontSize: 12,
        lineHeight: '15px',
        fontFamily: T.mono,
        fontWeight: 500,
        color: isWinner ? T.textAmberBright : T.textPrimary,
        fontVariantNumeric: 'tabular-nums',
      }}>
        <AnimatedNumber value={player.stack} delayMs={cue.stack ?? 0} />
      </div>

      {/* Hero's fanned hole cards */}
      {isMe && (
        <div id={cardsId} style={{ marginTop: 6, display: 'flex', gap: 4, height: 74, alignItems: 'center', justifyContent: 'center' }}>
          {peekMode ? view.myHoleCards.map((card) => <CardFace key={card} card={card} size="md" />) : (
            <AnimatePresence>
              {myCards.map((card, i) => (
                <motion.div
                  key={`${view.handNumber}-${i}`}
                  exit={mucked}
                  style={{ transform: `rotate(${i === 0 ? -3.5 : 3.5}deg)` }}
                >
                  <FlippingCard
                    card={card}
                    size="md"
                    {...(cue.dealt ? { appearMs: cue.dealt[i], flipMs: cue.flip ?? cue.dealt[1], from: { x: 0, y: -12 } } : {})}
                    {...emphasis(card)}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </div>
      )}

      {/* Opponent's shown hand at showdown */}
      <AnimatePresence>
        {!isMe && revealedHand && (
          <motion.div
            key={`${view.handNumber}-shown`}
            exit={{ opacity: 0, transition: { duration: sec(MS.clear) } }}
            style={{ position: 'absolute', left: '50%', top: '50%', x: handAt.x, y: handAt.y, translate: '-50% -50%', display: 'flex', gap: 5, zIndex: 3 }}
          >
            {revealedHand.cards.map((card, i) => (
              <FlippingCard
                key={`${view.handNumber}-${i}`}
                card={card}
                size="sm"
                {...(cue.reveal !== undefined ? { appearMs: Math.max(0, cue.reveal - 120), flipMs: cue.reveal, from: { x: -handAt.x * 0.4, y: -handAt.y * 0.4 } } : {})}
                {...emphasis(card)}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Action / showdown hand badge */}
      <div style={{ position: 'absolute', left: -40, right: -40, bottom: -9, display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 4 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {badge && (
            <motion.div
              key={`${badge.label}-${player.lastAction?.amount ?? ''}`}
              initial={{ opacity: 0, scale: 0.75, y: 3 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.12 } }}
              transition={{ delay: sec(badgeDelay), type: 'spring', stiffness: 560, damping: 28 }}
              style={{
                background: badge.bg,
                color: badge.color,
                fontFamily: T.sans,
                fontSize: 10,
                fontWeight: 700,
                lineHeight: '16px',
                height: 18,
                boxSizing: 'border-box',
                padding: '0 8px',
                borderRadius: 9,
                border: `1px solid ${badge.border}`,
                boxShadow: '0 2px 8px rgba(0,0,0,0.45)',
                whiteSpace: 'nowrap',
                maxWidth: 168,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {badge.label}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
