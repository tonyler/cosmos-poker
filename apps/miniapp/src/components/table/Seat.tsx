import { AnimatePresence, motion } from 'framer-motion'
import type { ClientPlayerView, ClientView, RevealedHand } from '../../types.js'
import { FlippingCard } from '../ui/FlippingCard.js'
import { AnimatedNumber } from '../ui/AnimatedNumber.js'
import { TimerRing } from './TimerRing.js'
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
}

const AVATAR = 34
const RING = AVATAR + 10

function initials(name: string): string {
  return name.split(' ').map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase()
}

const ROLE_LABELS: Record<string, string> = { btn: 'BTN', sb: 'SB', bb: 'BB' }
const ROLE_COLORS: Record<string, { background: string; color: string; border: string }> = {
  btn: { background: '#fbbf24', color: '#201400', border: '#fde68a' },
  sb:  { background: '#2563eb', color: '#eff6ff', border: '#93c5fd' },
  bb:  { background: '#dc2626', color: '#fff7ed', border: '#fca5a5' },
}

// The amount of a bet is shown by the chips in front of the seat, so badges carry only the action.
interface ActionBadge { label: string; bg: string; color: string }

const MUTED = { bg: 'rgba(107,114,128,0.25)', color: T.textMuted }
const GREEN = { bg: 'rgba(5,150,105,0.25)', color: T.textGreen }
const PURPLE = { bg: T.bgPurple, color: T.textPurple }
const AMBER = { bg: T.bgAmber, color: T.textAmber }

function getActionBadge(player: ClientPlayerView, isActing: boolean): ActionBadge | null {
  if (player.status === 'eliminated') return player.finishPlace === 1 ? null : { label: 'Busted', bg: 'rgba(75,85,99,0.4)', color: T.textDim }
  if (player.status === 'folded') return { label: 'Folded', ...MUTED }
  if (player.status === 'allin' && !player.lastAction) return { label: 'All-In', ...AMBER }
  // The countdown ring around the avatar marks whose turn it is.
  if (isActing) return null

  const la = player.lastAction
  if (!la) return null
  switch (la.type) {
    case 'fold':  return { label: 'Folded', ...MUTED }
    case 'check': return { label: 'Check', ...GREEN }
    case 'call':  return { label: 'Call', ...GREEN }
    case 'bet':   return { label: 'Bet', ...PURPLE }
    case 'raise': return { label: 'Raise', ...PURPLE }
    case 'allin': return { label: 'All-In', ...AMBER }
  }
}

export function Seat({ player, isMe, view, nameMap, photoUrl, revealedHand, isWinner, settled = false, cue = {}, muck = { x: 0, y: -60 } }: SeatProps) {
  const name = nameMap[player.userId] ?? player.userId.slice(0, 8)
  const isActing = view.actingUserId === player.userId
  // The engine also marks the 1st-place finisher eliminated (they leave the table as winner).
  const out = player.status === 'eliminated' && player.finishPlace !== 1
  const folded = player.status === 'folded'
  // At showdown the hands speak; last actions from the river would just cover them.
  const badge = view.revealedHands?.length && !folded && !out ? null : getActionBadge(player, isActing)
  const role = player.role ? ROLE_COLORS[player.role] : null
  // Real photo, then robot avatars for opponents (bots look like bots), then initials.
  const avatarSrc = photoUrl ?? (!isMe ? `https://robohash.org/${player.userId}?set=set1&size=80x80` : null)
  const emphasisMs = cue.emphasis ?? 0

  // Cards in front of this seat. Mine face up; an opponent's face down until shown.
  const myCards = isMe && !folded && !out ? view.myHoleCards : []
  const showFaces = isMe ? myCards.length > 0 : Boolean(revealedHand)
  const faces = isMe ? myCards : revealedHand?.cards ?? []
  const backs = !isMe && !showFaces && !out && !folded
  const best = new Set(revealedHand?.bestFive ?? [])
  const mucked = { opacity: 0, x: muck.x * 0.45, y: muck.y * 0.45, rotate: 25, scale: 0.7, transition: { duration: sec(320), ease: EASE_IN_OUT } }

  return (
    <div
      data-testid="seat"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 3,
        opacity: out ? 0.4 : folded ? 0.55 : 1,
        transition: `opacity 0.3s, background 0.25s ease ${emphasisMs}ms, border-color 0.25s ease ${emphasisMs}ms, box-shadow 0.3s ease ${emphasisMs}ms`,
        background: isWinner ? T.bgAmber : isActing ? T.bgPurple : isMe ? 'rgba(79,70,229,0.12)' : 'rgba(13,11,30,0.75)',
        border: isWinner ? '1.5px solid rgba(245,158,11,0.9)'
          : isActing ? `1.5px solid ${T.borderStrong}`
          : isMe ? '1.5px solid rgba(124,58,237,0.5)'
          : `1.5px solid ${T.borderRow}`,
        borderRadius: 12,
        padding: '6px 7px',
        minWidth: 78,
        boxShadow: isWinner ? '0 0 22px rgba(245,158,11,0.35)' : undefined,
      }}
    >
      <div style={{ position: 'relative', width: RING, height: RING, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {isActing && (
          <div style={{ position: 'absolute', inset: 0 }}>
            <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={RING} showSeconds={false} />
          </div>
        )}
        <div style={{
          width: AVATAR, height: AVATAR, borderRadius: '50%',
          background: isMe ? 'linear-gradient(135deg, #7c3aed, #4f46e5)' : 'linear-gradient(135deg, #374151, #1f2937)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 11, fontWeight: 700, color: T.textPrimary, fontFamily: T.syne, overflow: 'hidden',
        }}>
          {avatarSrc ? (
            <img src={avatarSrc} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
          ) : initials(name)}
        </div>

        {/* An opponent's two cards, face down, tucked beside the avatar. */}
        <AnimatePresence>
          {backs && [0, 1].map((i) => (
            <motion.div
              key={`${view.handNumber}-back-${i}`}
              exit={mucked}
              style={{ position: 'absolute', left: -21 + i * 8, top: 8 + i, rotate: i === 0 ? -12 : 4, zIndex: 1 }}
            >
              <FlippingCard card={null} size="xs" {...(cue.dealt ? { appearMs: cue.dealt[i], from: { x: 0, y: -4 } } : {})} />
            </motion.div>
          ))}
        </AnimatePresence>

        {/* Dealer / blind marker: top-right, clear of the name below. */}
        {role && player.role && (
          <div style={{
            position: 'absolute', top: -2, right: -14, height: 18, minWidth: 24, padding: '0 5px', borderRadius: 9,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: role.background, border: `1px solid ${role.border}`, boxShadow: '0 2px 6px rgba(0,0,0,0.55)',
            color: role.color, fontSize: 9, lineHeight: 1, fontWeight: 800, fontFamily: T.mono, letterSpacing: '0.03em', zIndex: 2,
          }}>
            {ROLE_LABELS[player.role]}
          </div>
        )}
      </div>

      <div style={{ maxWidth: 80, fontSize: 10, fontFamily: T.syne, fontWeight: 800, color: isActing ? T.textPrimary : T.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {name}
      </div>

      <div data-testid="seat-stack" style={{ fontSize: 11, fontFamily: T.mono, fontWeight: 700, color: T.textPrimary }}>
        <AnimatedNumber value={player.stack} delayMs={cue.stack ?? 0} />
      </div>

      <AnimatePresence mode="popLayout" initial={false}>
        {badge && (
          <motion.div
            key={`${badge.label}-${player.lastAction?.amount ?? ''}`}
            initial={{ opacity: 0, scale: 0.7, y: 3 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.12 } }}
            transition={{ type: 'spring', stiffness: 600, damping: 26 }}
            style={{
              background: badge.bg, color: badge.color, fontFamily: T.syne, fontSize: 10, fontWeight: 800,
              padding: '2px 6px', borderRadius: 6, border: `1px solid ${badge.color}40`, textAlign: 'center', lineHeight: 1.2,
            }}
          >
            {badge.label}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Face-up cards: mine, or an opponent's at showdown. */}
      <AnimatePresence>
        {showFaces && (
          <motion.div
            key={`${view.handNumber}-faces`}
            exit={mucked}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, marginTop: 2 }}
          >
            <div style={{ display: 'flex', gap: 3 }}>
              {faces.map((card, i) => (
                <FlippingCard
                  key={`${view.handNumber}-${i}`}
                  card={card}
                  size="sm"
                  {...(isMe && cue.dealt ? { appearMs: cue.dealt[i], flipMs: cue.flip ?? cue.dealt[1], from: { x: 0, y: -10 } } : {})}
                  {...(!isMe && cue.reveal !== undefined ? { appearMs: Math.max(0, cue.reveal - 120), flipMs: cue.reveal, from: { x: -10, y: -4 } } : {})}
                  highlighted={settled && Boolean(revealedHand) && Boolean(isWinner) && best.has(card)}
                  dim={settled && Boolean(revealedHand) && (!isWinner || !best.has(card))}
                  emphasisMs={emphasisMs}
                />
              ))}
            </div>
            {revealedHand && (
              <motion.div
                initial={cue.reveal !== undefined || cue.emphasis !== undefined ? { opacity: 0, y: -3 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: sec((cue.reveal ?? cue.emphasis ?? 0) + MS.flip * 0.6), duration: 0.25 }}
                style={{ fontFamily: T.syne, fontSize: 10, fontWeight: 800, color: isWinner ? T.textAmber : T.textMuted, whiteSpace: 'nowrap' }}
              >
                {revealedHand.handName}
              </motion.div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
