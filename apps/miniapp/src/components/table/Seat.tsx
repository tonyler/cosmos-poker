import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { ClientPlayerView, ClientView, RevealedHand } from '../../types.js'
import { FlippingCard } from '../ui/FlippingCard.js'
import { AnimatedNumber } from '../ui/AnimatedNumber.js'
import { TimerRing } from './TimerRing.js'
import { MY_SEAT_BOX, SEAT_BOX } from './geometry.js'
import { EASE_IN_OUT, MS, sec } from '../../lib/motion.js'
import { T } from '../../lib/tokens.js'

/** Per-seat timing from the director's cue. Absent fields mean "now". */
export interface SeatCue {
  /** when each hole card lands (new hand) */
  dealt?: [number, number]
  /** when my cards turn face up (new hand) */
  flip?: number
  /** when this player's cards turn face up at showdown */
  reveal?: number
  /** when the stack counts to its new value */
  stack?: number
  /** when winning/losing emphasis applies */
  emphasis?: number
}

interface SeatProps {
  player: ClientPlayerView
  isMe: boolean
  view: ClientView
  nameMap: Record<string, string>
  photoUrl: string | null
  revealedHand?: RevealedHand
  isWinner?: boolean
  /** a winner has been decided this hand (so non-winners dim their cards) */
  settled?: boolean
  cue?: SeatCue
  /** direction to the board (px), where folded cards go */
  muck?: { x: number; y: number }
  /** where an opponent's shown hand sits, relative to the seat centre (px) */
  handAt?: { x: number; y: number }
}

const AVATAR = 34
const RING = AVATAR + 10
const CARD_GAP = 5

function initials(name: string): string {
  return name.split(/[\s_]+/).map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase()
}

/** The player's photo, or their initials when there is none or it fails to load. */
export function Avatar({ photoUrl, name }: { photoUrl: string | null; name: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (photoUrl && failed !== photoUrl) {
    return <img src={photoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={() => setFailed(photoUrl)} />
  }
  return <>{initials(name)}</>
}

const ROLE_LABELS: Record<string, string> = { btn: 'BTN', sb: 'SB', bb: 'BB' }
const ROLE_COLORS: Record<string, { background: string; color: string; border: string }> = {
  btn: { background: '#fbbf24', color: '#201400', border: '#fde68a' },
  sb:  { background: '#2563eb', color: '#eff6ff', border: '#93c5fd' },
  bb:  { background: '#dc2626', color: '#fff7ed', border: '#fca5a5' },
}

interface Badge { label: string; bg: string; color: string }

const MUTED = { bg: '#2a2840', color: T.textMuted }
const GREEN = { bg: '#0f3b2e', color: T.textGreen }
const PURPLE = { bg: '#2e1f63', color: T.textPurple }
const AMBER = { bg: '#3d2a0a', color: T.textAmber }

// The amount of a bet is shown by the chips in front of the seat, so badges carry only the action.
function actionBadge(player: ClientPlayerView, isActing: boolean): Badge | null {
  if (player.status === 'eliminated') return player.finishPlace === 1 ? null : { label: 'Busted', bg: '#1f2030', color: T.textDim }
  if (player.status === 'folded') return { label: 'Folded', ...MUTED }
  if (player.status === 'allin' && !player.lastAction) return { label: 'All-In', ...AMBER }
  // The countdown ring around the avatar marks whose turn it is.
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

export function Seat({ player, isMe, view, nameMap, photoUrl, revealedHand, isWinner, settled = false, cue = {}, muck = { x: 0, y: -60 }, handAt = { x: 0, y: 90 } }: SeatProps) {
  const name = nameMap[player.userId] ?? player.userId.slice(0, 8)
  const isActing = view.actingUserId === player.userId
  // The engine also marks the 1st-place finisher eliminated (they leave the table as winner).
  const out = player.status === 'eliminated' && player.finishPlace !== 1
  const folded = player.status === 'folded'
  const showdown = Boolean(view.revealedHands?.length)
  const role = player.role ? ROLE_COLORS[player.role] : null
  const emphasisMs = cue.emphasis ?? 0
  const box = isMe ? MY_SEAT_BOX : SEAT_BOX

  // At showdown the hand name replaces the action badge; river actions would only cover the cards.
  const badge: Badge | null = showdown && !folded && !out
    ? (revealedHand ? { label: revealedHand.handName, ...(isWinner ? AMBER : MUTED) } : null)
    : actionBadge(player, isActing)
  const badgeDelay = showdown && revealedHand ? (cue.reveal ?? cue.emphasis ?? 0) + MS.flip * 0.6 : 0

  // Mine stay on the table through a showdown, even the hand that busted me.
  const myCards = isMe && !folded && (!out || revealedHand) ? view.myHoleCards : []
  const backs = !isMe && !revealedHand && !out && !folded
  const best = new Set(revealedHand?.bestFive ?? [])
  const mucked = { opacity: 0, x: muck.x * 0.45, y: muck.y * 0.45, rotate: 25, scale: 0.7, transition: { duration: sec(320), ease: EASE_IN_OUT } }
  const emphasis = (card: string) => ({
    highlighted: settled && Boolean(revealedHand) && Boolean(isWinner) && best.has(card),
    dim: settled && Boolean(revealedHand) && (!isWinner || !best.has(card)),
    emphasisMs,
  })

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
        gap: 3,
        padding: '6px 6px 0',
        opacity: out ? 0.4 : folded ? 0.55 : 1,
        transition: `opacity 0.3s, background 0.25s ease ${emphasisMs}ms, border-color 0.25s ease ${emphasisMs}ms, box-shadow 0.3s ease ${emphasisMs}ms`,
        background: isWinner ? '#2a1d07' : isActing ? '#1f1650' : isMe ? '#17123d' : 'rgba(13,11,30,0.82)',
        border: isWinner ? '1.5px solid rgba(245,158,11,0.9)'
          : isActing ? `1.5px solid ${T.borderStrong}`
          : isMe ? '1.5px solid rgba(124,58,237,0.5)'
          : `1.5px solid ${T.borderRow}`,
        borderRadius: 14,
        boxShadow: isWinner ? '0 0 22px rgba(245,158,11,0.35)' : undefined,
      }}
    >
      <div style={{ position: 'relative', width: RING, height: RING, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {isActing && (
          <div style={{ position: 'absolute', inset: 0 }}>
            <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={RING} showSeconds={false} />
          </div>
        )}
        <div style={{
          width: AVATAR, height: AVATAR, borderRadius: '50%',
          background: isMe ? 'linear-gradient(135deg, #7c3aed, #4f46e5)' : 'linear-gradient(135deg, #374151, #1f2937)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 12, fontWeight: 700, color: T.textPrimary, fontFamily: T.ui, overflow: 'hidden',
        }}>
          <Avatar photoUrl={photoUrl} name={name} />
        </div>

        {/* An opponent's two cards, face down, fanned beside the avatar. */}
        <AnimatePresence>
          {backs && [0, 1].map((i) => (
            <motion.div
              key={`${view.handNumber}-back-${i}`}
              exit={mucked}
              style={{ position: 'absolute', left: -21 + i * 8, top: 9, rotate: i === 0 ? -8 : 6, transformOrigin: '50% 100%', zIndex: 1 }}
            >
              <FlippingCard card={null} size="xs" {...(cue.dealt ? { appearMs: cue.dealt[i], from: { x: 0, y: -4 } } : {})} />
            </motion.div>
          ))}
        </AnimatePresence>

        {role && player.role && (
          <div style={{
            position: 'absolute', top: -2, right: -16, height: 18, minWidth: 24, padding: '0 5px', borderRadius: 9,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: role.background, border: `1px solid ${role.border}`, boxShadow: '0 2px 6px rgba(0,0,0,0.55)',
            color: role.color, fontSize: 10, lineHeight: 1, fontWeight: 700, fontFamily: T.mono, letterSpacing: '0.03em', zIndex: 2,
          }}>
            {ROLE_LABELS[player.role]}
          </div>
        )}
      </div>

      <div style={{ width: '100%', textAlign: 'center', fontSize: 11, lineHeight: '13px', fontFamily: T.ui, fontWeight: 700, color: isActing ? T.textPrimary : T.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {name}
      </div>

      <div data-testid="seat-stack" style={{ fontSize: 12, lineHeight: '14px', fontFamily: T.mono, fontWeight: 700, color: T.textPrimary, fontVariantNumeric: 'tabular-nums' }}>
        <AnimatedNumber value={player.stack} delayMs={cue.stack ?? 0} />
      </div>

      {/* My two cards, in a place that is always reserved for them. */}
      {isMe && (
        <div style={{ marginTop: 4, display: 'flex', gap: CARD_GAP, height: 64 }}>
          <AnimatePresence>
            {myCards.map((card, i) => (
              <motion.div key={`${view.handNumber}-${i}`} exit={mucked}>
                <FlippingCard
                  card={card}
                  size="sm"
                  {...(cue.dealt ? { appearMs: cue.dealt[i], flipMs: cue.flip ?? cue.dealt[1], from: { x: 0, y: -10 } } : {})}
                  {...emphasis(card)}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      )}

      {/* An opponent's hand at showdown: turned over just outside the box, on the board side. */}
      <AnimatePresence>
        {!isMe && revealedHand && (
          <motion.div
            key={`${view.handNumber}-shown`}
            exit={{ opacity: 0, transition: { duration: sec(MS.clear) } }}
            style={{ position: 'absolute', left: '50%', top: '50%', x: handAt.x, y: handAt.y, translate: '-50% -50%', display: 'flex', gap: CARD_GAP, zIndex: 3 }}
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

      {/* Badge on the bottom edge: action, then the hand name at showdown. */}
      <div style={{ position: 'absolute', left: -44, right: -44, bottom: -9, display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 4 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {badge && (
            <motion.div
              key={`${badge.label}-${player.lastAction?.amount ?? ''}`}
              initial={{ opacity: 0, scale: 0.7, y: 3 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.12 } }}
              transition={{ delay: sec(badgeDelay), type: 'spring', stiffness: 600, damping: 26 }}
              style={{
                background: badge.bg, color: badge.color, fontFamily: T.ui, fontSize: 10, fontWeight: 700, lineHeight: '16px',
                height: 18, boxSizing: 'border-box', padding: '0 8px', borderRadius: 9, border: `1px solid ${badge.color}55`,
                whiteSpace: 'nowrap', maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis',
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
