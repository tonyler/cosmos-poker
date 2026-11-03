import type { ClientPlayerView, ClientView, RevealedHand } from '../../types.js'
import { PlayingCard } from '../ui/PlayingCard.js'
import { TimerRing } from './TimerRing.js'
import { T } from '../../lib/tokens.js'

interface SeatProps {
  player: ClientPlayerView
  isMe: boolean
  view: ClientView
  nameMap: Record<string, string>
  photoUrl: string | null
  revealedHand?: RevealedHand
  isWinner?: boolean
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

interface ActionBadge { label: string; amount?: string; bg: string; color: string }

const MUTED = { bg: 'rgba(107,114,128,0.25)', color: T.textMuted }
const GREEN = { bg: 'rgba(5,150,105,0.25)', color: T.textGreen }
const PURPLE = { bg: T.bgPurple, color: T.textPurple }
const AMBER = { bg: T.bgAmber, color: T.textAmber }

function getActionBadge(player: ClientPlayerView, isActing: boolean): ActionBadge | null {
  if (player.status === 'eliminated') return { label: 'Busted', bg: 'rgba(75,85,99,0.4)', color: T.textDim }
  if (player.status === 'folded') return { label: 'Folded', ...MUTED }
  if (player.status === 'allin' && !player.lastAction) return { label: 'All-In', ...AMBER }
  // The countdown ring around the avatar marks whose turn it is.
  if (isActing) return null

  const la = player.lastAction
  if (!la) return null
  const amount = la.amount != null ? la.amount.toLocaleString() : undefined
  switch (la.type) {
    case 'fold':  return { label: 'Folded', ...MUTED }
    case 'check': return { label: 'Check', ...GREEN }
    case 'call':  return { label: 'Call', amount, ...GREEN }
    case 'bet':   return { label: 'Bet', amount, ...PURPLE }
    case 'raise': return { label: 'Raise', amount, ...PURPLE }
    case 'allin': return { label: 'All-In', amount, ...AMBER }
  }
}

export function Seat({ player, isMe, view, nameMap, photoUrl, revealedHand, isWinner }: SeatProps) {
  const name = nameMap[player.userId] ?? player.userId.slice(0, 8)
  const isActing = view.actingUserId === player.userId
  const isDimmed = player.status === 'eliminated' || player.status === 'folded'
  const badge = getActionBadge(player, isActing)
  const role = player.role ? ROLE_COLORS[player.role] : null
  // Real photo, then robot avatars for opponents (bots look like bots), then initials.
  const avatarSrc = photoUrl ?? (!isMe ? `https://robohash.org/${player.userId}?set=set1&size=80x80` : null)

  return (
    <div
      data-testid="seat"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 3,
        opacity: isDimmed ? 0.4 : 1,
        transition: 'opacity 0.3s, background 0.2s ease, border-color 0.2s ease',
        background: isWinner ? T.bgAmber : isActing ? T.bgPurple : isMe ? 'rgba(79,70,229,0.12)' : 'rgba(13,11,30,0.75)',
        border: isWinner ? '1.5px solid rgba(245,158,11,0.9)'
          : isActing ? `1.5px solid ${T.borderStrong}`
          : isMe ? '1.5px solid rgba(124,58,237,0.5)'
          : `1.5px solid ${T.borderRow}`,
        borderRadius: 12,
        padding: '6px 7px',
        minWidth: 78,
        boxShadow: isWinner ? '0 0 16px rgba(245,158,11,0.3)' : undefined,
      }}
    >
      <div style={{ position: 'relative', width: RING, height: RING, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {isActing && (
          <div style={{ position: 'absolute', inset: 0 }}>
            <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={RING} showSeconds={false} />
          </div>
        )}
        <div style={{
          width: AVATAR,
          height: AVATAR,
          borderRadius: '50%',
          background: isMe ? 'linear-gradient(135deg, #7c3aed, #4f46e5)' : 'linear-gradient(135deg, #374151, #1f2937)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          fontWeight: 700,
          color: T.textPrimary,
          fontFamily: T.syne,
          overflow: 'hidden',
        }}>
          {avatarSrc ? (
            <img
              src={avatarSrc}
              alt={name}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
            />
          ) : initials(name)}
        </div>

        {/* Dealer / blind marker: top-right, clear of the name below. */}
        {role && player.role && (
          <div style={{
            position: 'absolute',
            top: -2,
            right: -14,
            height: 18,
            minWidth: 24,
            padding: '0 5px',
            borderRadius: 9,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: role.background,
            border: `1px solid ${role.border}`,
            boxShadow: '0 2px 6px rgba(0,0,0,0.55)',
            color: role.color,
            fontSize: 9,
            lineHeight: 1,
            fontWeight: 800,
            fontFamily: T.mono,
            letterSpacing: '0.03em',
          }}>
            {ROLE_LABELS[player.role]}
          </div>
        )}
      </div>

      <div style={{
        maxWidth: 80,
        fontSize: 10,
        fontFamily: T.syne,
        fontWeight: 800,
        color: isActing ? T.textPrimary : T.textSecondary,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}>
        {name}
      </div>

      <div data-testid="seat-stack" style={{ fontSize: 11, fontFamily: T.mono, fontWeight: 700, color: T.textPrimary }}>
        {player.stack.toLocaleString()}
      </div>

      {badge && (
        <div style={{
          background: badge.bg,
          color: badge.color,
          fontFamily: T.syne,
          fontSize: 10,
          fontWeight: 800,
          padding: '2px 6px',
          borderRadius: 6,
          border: `1px solid ${badge.color}40`,
          textAlign: 'center',
          lineHeight: 1.2,
        }}>
          {badge.label}
          {badge.amount && (
            <div style={{ fontFamily: T.mono, fontSize: 10, fontWeight: 600, opacity: 0.9 }}>{badge.amount}</div>
          )}
        </div>
      )}

      {/* Hole cards: always mine; opponents' only when revealed at showdown. */}
      {revealedHand ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, marginTop: 2 }}>
          <div style={{ display: 'flex', gap: 3 }}>
            {revealedHand.cards.map((card, i) => {
              const inBest = revealedHand.bestFive.includes(card)
              return (
                <div key={i} style={{ opacity: inBest ? 1 : 0.4, transition: 'opacity 0.2s' }}>
                  <PlayingCard card={card} size="sm" highlighted={inBest} />
                </div>
              )
            })}
          </div>
          <div style={{ fontFamily: T.syne, fontSize: 10, fontWeight: 800, color: T.textAmber, whiteSpace: 'nowrap' }}>
            {revealedHand.handName}
          </div>
        </div>
      ) : isMe && view.myHoleCards.length > 0 ? (
        <div style={{ display: 'flex', gap: 3, marginTop: 2 }}>
          {view.myHoleCards.map((card, i) => <PlayingCard key={i} card={card} size="sm" />)}
        </div>
      ) : null}
    </div>
  )
}
