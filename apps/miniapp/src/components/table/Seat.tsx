import type { ClientPlayerView, ClientView, RevealedHand } from '../../types.js'
import { PlayingCard } from '../ui/PlayingCard.js'
import { T } from '../../lib/tokens.js'

// Inject keyframe once so the active seat can pulse
if (typeof document !== 'undefined' && !document.getElementById('seat-glow-style')) {
  const s = document.createElement('style')
  s.id = 'seat-glow-style'
  s.textContent = `
    @keyframes seatPulse {
      0%,100% { box-shadow: 0 0 8px rgba(167,139,250,0.7), 0 0 18px rgba(167,139,250,0.35); }
      50%      { box-shadow: 0 0 16px rgba(167,139,250,1),   0 0 32px rgba(167,139,250,0.55); }
    }
  `
  document.head.appendChild(s)
}

interface SeatProps {
  player: ClientPlayerView | null
  isMe: boolean
  view: ClientView
  nameMap: Record<string, string>
  photoUrl: string | null
  revealedHand?: RevealedHand
  isWinner?: boolean
}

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

function getActionBadge(player: ClientPlayerView, isActing: boolean): ActionBadge | null {
  if (player.status === 'eliminated') return { label: 'Busted', bg: 'rgba(75,85,99,0.4)', color: T.textDim }
  if (player.status === 'folded') return { label: 'Folded', bg: 'rgba(107,114,128,0.25)', color: T.textMuted }
  if (player.status === 'allin' && !player.lastAction) return { label: 'All-In', bg: T.bgAmber, color: T.textAmber }
  if (isActing) return { label: 'Turn', bg: T.bgPurple, color: T.textPurple }

  const la = player.lastAction
  if (!la) return null

  const amt = la.amount != null ? la.amount.toLocaleString() : undefined
  switch (la.type) {
    case 'fold':   return { label: 'Folded',  bg: 'rgba(107,114,128,0.25)', color: T.textMuted }
    case 'check':  return { label: 'Check ✓', bg: 'rgba(5,150,105,0.25)',   color: T.textGreen }
    case 'call':   return { label: 'Call',    amount: amt, bg: 'rgba(5,150,105,0.25)',   color: T.textGreen }
    case 'bet':    return { label: 'Bet',     amount: amt, bg: T.bgPurple,               color: T.textPurple }
    case 'raise':  return { label: 'Raise',   amount: amt, bg: T.bgPurple,               color: T.textPurple }
    case 'allin':  return { label: 'All-In',  amount: amt, bg: T.bgAmber,                color: T.textAmber }
  }
}

export function Seat({ player, isMe, view, nameMap, photoUrl, revealedHand, isWinner }: SeatProps) {
  if (!player) {
    return (
      <div style={{
        width: 72, height: 72, borderRadius: '50%',
        background: T.rowBg,
        border: `1px dashed ${T.borderRow}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}>
        <span style={{
          fontSize: 10,
          fontFamily: T.syne,
          fontWeight: 600,
          color: 'rgba(255,255,255,0.18)',
          letterSpacing: '0.02em',
        }}>
          EMPTY
        </span>
      </div>
    )
  }

  const playerName = nameMap[player.userId] ?? player.userId.slice(0, 8)
  const displayName = playerName
  const isActing = view.actingUserId === player.userId
  const isDealer = view.buttonSeat === player.seatIndex
  const isDimmed = player.status === 'eliminated' || player.status === 'folded'
  const badge = getActionBadge(player, isActing)

  const cardBorder = isWinner
    ? '1.5px solid rgba(245,158,11,0.9)'
    : isActing
      ? `2px solid ${T.borderStrong}`
      : isMe
        ? '1.5px solid rgba(124,58,237,0.5)'
        : `1.5px solid ${T.borderRow}`

  const cardBg = isWinner
    ? T.bgAmber
    : isActing
      ? T.bgPurple
      : isMe
        ? 'rgba(79,70,229,0.12)'
        : 'rgba(13,11,30,0.75)'

  const avatarGradient = isMe
    ? 'linear-gradient(135deg, #7c3aed, #4f46e5)'
    : 'linear-gradient(135deg, #374151, #1f2937)'

  return (
    <div
      data-testid="seat"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 3,
        opacity: isDimmed ? 0.4 : 1,
        transition: 'opacity 0.3s, background 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease',
        background: cardBg,
        border: cardBorder,
        borderRadius: 12,
        padding: '6px 7px',
        minWidth: 78,
        boxShadow: isWinner ? '0 0 16px rgba(245,158,11,0.3)' : undefined,
        animation: isActing
            ? 'seatPulse 1.5s ease-in-out infinite'
            : 'none',
      }}
    >
      {/* Avatar */}
      <div style={{ position: 'relative' }}>
        <div style={{
          width: 34,
          height: 34,
          borderRadius: '50%',
          background: avatarGradient,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          fontWeight: 700,
          color: T.textPrimary,
          fontFamily: T.syne,
          border: isActing ? `2px solid ${T.textPurple}` : `2px solid ${T.borderRow}`,
          position: 'relative',
          zIndex: 2,
          overflow: 'hidden',
        }}>
          {(() => {
            // Real photo > robohash for opponents (fun robot avatars for bots) > initials for me
            const src = photoUrl ?? (!isMe ? `https://robohash.org/${player.userId}?set=set1&size=80x80` : null)
            return src ? (
              <img
                src={src}
                alt={playerName}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
              />
            ) : initials(displayName)
          })()}
        </div>

        {/* High-contrast, fixed-height dealer/blind marker. */}
        {player.role && (() => {
          const roleColor = ROLE_COLORS[player.role]
          return (
            <div style={{
              position: 'absolute',
              bottom: -7,
              right: -11,
              height: 18,
              minWidth: player.role === 'btn' ? 29 : 24,
              padding: '0 5px',
              borderRadius: 9,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: roleColor.background,
              border: `1px solid ${roleColor.border}`,
              boxShadow: '0 2px 6px rgba(0,0,0,0.55)',
              color: roleColor.color,
              fontSize: 9,
              lineHeight: 1,
              fontWeight: 800,
              fontFamily: T.mono,
              zIndex: 3,
              letterSpacing: '0.03em',
            }}>
              {ROLE_LABELS[player.role]}
            </div>
          )
        })()}
      </div>

      {/* Winner crown badge */}
      {isWinner && (
        <div style={{
          fontFamily: T.syne,
          fontSize: 10,
          fontWeight: 800,
          color: T.textAmber,
          letterSpacing: '0.02em',
          background: T.bgAmber,
          border: `1px solid ${T.borderAmber}`,
          borderRadius: 6,
          padding: '1px 5px',
          whiteSpace: 'nowrap',
        }}>
          🏆 WINNER
        </div>
      )}

      {/* Name row with dealer dot */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 3,
        maxWidth: 80,
      }}>
        {isDealer && !player.role && (
          <div style={{
            width: 7, height: 7, borderRadius: '50%',
            background: T.textAmber, flexShrink: 0,
          }} />
        )}
        <div style={{
          fontSize: 10,
          fontFamily: T.syne,
          fontWeight: 800,
          color: isActing ? T.textPrimary : T.textSecondary,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}>
          {displayName}
        </div>
      </div>

      {/* Stack */}
      <div data-testid="seat-stack" style={{
        fontSize: 11,
        fontFamily: T.mono,
        fontWeight: 700,
        color: isActing ? T.textPrimary : '#f8fafc',
      }}>
        {player.stack.toLocaleString()}
      </div>


      {/* Action badge */}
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
            <div style={{ fontFamily: T.mono, fontSize: 10, fontWeight: 600, opacity: 0.9 }}>
              {badge.amount}
            </div>
          )}
        </div>
      )}

      {/* Hole cards — always show mine; show opponents' when revealed at showdown */}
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
          <div style={{
            fontFamily: T.syne,
            fontSize: 10,
            fontWeight: 800,
            color: T.textAmber,
            letterSpacing: '0.02em',
            textAlign: 'center',
            whiteSpace: 'nowrap',
            textShadow: '0 0 8px rgba(245,158,11,0.5)',
          }}>
            {revealedHand.handName.toUpperCase()}
          </div>
        </div>
      ) : isMe && view.myHoleCards.length > 0 ? (
        <div style={{ display: 'flex', gap: 3, marginTop: 2 }}>
          {view.myHoleCards.map((card, i) => (
            <PlayingCard key={i} card={card} size="sm" />
          ))}
        </div>
      ) : null}
    </div>
  )
}
