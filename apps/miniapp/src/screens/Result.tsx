import { useEffect, useState, useCallback, useRef } from 'react'
import { MotionConfig, motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { Atom, Button } from '../components/ui/kit.js'
import { medallionGradient } from '../components/table/Seat.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'

const PLACE_COLORS = [T.textAmberBright, T.textSecondary, T.textAmber, T.textMuted, T.textDim, T.textDim]

// Subtle falling gold sparks (transform + opacity only; skipped when reduced-motion is set)
const SPARKS = [
  { left: '16%', size: 4, delay: 0.0, duration: 3.4, drift: 8 },
  { left: '28%', size: 3, delay: 0.9, duration: 3.8, drift: -6 },
  { left: '41%', size: 5, delay: 0.4, duration: 3.1, drift: 10 },
  { left: '53%', size: 3, delay: 1.3, duration: 3.6, drift: -8 },
  { left: '66%', size: 4, delay: 0.2, duration: 3.3, drift: 7 },
  { left: '78%', size: 3, delay: 1.1, duration: 3.9, drift: -9 },
  { left: '34%', size: 4, delay: 1.8, duration: 3.5, drift: 5 },
  { left: '60%', size: 3, delay: 0.6, duration: 3.2, drift: -5 },
] as const

function GoldSparks() {
  const reduce = useReducedMotion()
  if (reduce) return null
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 0 }}>
      {SPARKS.map((s, i) => (
        <motion.div
          key={i}
          initial={{ y: -12, x: 0, opacity: 0, rotate: 45 }}
          animate={{ y: 240, x: [0, s.drift, 0], opacity: [0, 0.85, 0.55, 0], rotate: 135 }}
          transition={{ duration: s.duration, delay: s.delay, repeat: Infinity, ease: 'linear' }}
          style={{
            position: 'absolute',
            left: s.left,
            top: 0,
            width: s.size,
            height: s.size,
            borderRadius: 1,
            background: i % 2 === 0 ? T.textAmberBright : T.textAmber,
          }}
        />
      ))}
    </div>
  )
}

function statusLabel(status: SngInfo['status'] | undefined): string {
  switch (status) {
    case 'finished': return 'Settled'
    case 'cancelled': return 'Cancelled · refunded'
    case 'needs_review': return 'Paused for review'
    default: return 'Finalizing…'
  }
}

export function Result() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)
  const view = useStore((s) => s.view)
  const nameMap = useStore((s) => s.nameMap)
  const photoMap = useStore((s) => s.photoMap)
  const setScreen = useStore((s) => s.setScreen)
  const clearTable = useStore((s) => s.clearTable)
  const setMe = useStore((s) => s.setMe)

  const [sng, setSng] = useState<SngInfo | null>(null)
  const requestVersionRef = useRef(0)

  const fetchSng = useCallback(async () => {
    if (!sngId) return
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sng(token, sngId) as SngInfo
      if (requestVersion !== requestVersionRef.current) return
      setSng(data)
    } catch {
      // ignore
    }
  }, [token, sngId])

  const settlementComplete = sng?.status === 'finished' || sng?.status === 'cancelled' || sng?.status === 'needs_review'

  useEffect(() => {
    void fetchSng()
    if (settlementComplete) return () => { requestVersionRef.current += 1 }
    const id = setInterval(fetchSng, 1000)
    return () => {
      clearInterval(id)
      requestVersionRef.current += 1
    }
  }, [fetchSng, settlementComplete])

  const handleBackToLobby = async () => {
    if (!settlementComplete) return
    clearTable()
    setScreen('lobby')
    api.me(token).then(setMe).catch(() => {})
  }

  const placements = view?.finishPlacements ?? []
  const myUserId = view?.myUserId
  const myPlacement = placements.find((p) => p.userId === myUserId)
  const myPlace = myPlacement?.place ?? null
  const won = myPlace === 1

  // Only what settlement recorded is shown as paid: never a figure worked out here.
  const recordedPayout = (userId: string): string | null => {
    const amount = sng?.status === 'finished' ? sng.payoutsUatom?.[userId] : undefined
    return amount && BigInt(amount) > 0n ? amount : null
  }
  const myExactPayout = settlementComplete && sng?.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n
    ? sng.myPayoutUatom
    : null

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="menu-result"
        style={{
          position: 'relative',
          height: '100%',
          boxSizing: 'border-box',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'flex-start',
          background: won
            ? [
                'radial-gradient(ellipse 72% 34% at 50% 0%, rgba(252, 211, 77, 0.30) 0%, rgba(245, 158, 11, 0.10) 44%, transparent 74%)',
                `radial-gradient(ellipse 90% 55% at 50% 18%, rgba(22, 97, 77, 0.28) 0%, ${T.base} 68%)`,
              ].join(', ')
            : `radial-gradient(ellipse 80% 42% at 50% 0%, rgba(22, 97, 77, 0.30) 0%, ${T.base} 58%)`,
          paddingLeft: 20,
          paddingRight: 20,
          paddingBottom: 'max(36px, calc(env(safe-area-inset-bottom) + 20px))',
        }}
      >
        {won && <GoldSparks />}

        {/* Top warm brass lamp hairline */}
        {won && (
          <div
            aria-hidden
            style={{
              position: 'absolute',
              top: 0,
              left: '18%',
              right: '18%',
              height: 2,
              background: 'linear-gradient(90deg, transparent, #fcd34d, transparent)',
            }}
          />
        )}

        {/* Hero outcome — Syne display + exact, unanimated ATOM payout */}
        <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <div style={{
            fontFamily: T.syne,
            fontSize: won ? 32 : 26,
            fontWeight: 800,
            letterSpacing: '-0.02em',
            color: won ? T.textAmberBright : T.textPrimary,
            textAlign: 'center',
          }}>
            {won ? 'You won' : myPlace ? `Finished ${ordinal(myPlace)}` : 'Game over'}
          </div>

          {myExactPayout && (
            <div style={{
              display: 'inline-flex',
              alignItems: 'baseline',
              gap: 7,
              padding: '9px 18px',
              borderRadius: 999,
              background: T.bgAmber,
              border: `1px solid ${T.borderBrass}`,
              boxShadow: `inset 0 1px 0 ${T.highlightEdge}, ${T.shadowPill}`,
            }}>
              <Atom uatom={myExactPayout} size={22} free={false} />
              <span style={{ fontFamily: T.mono, fontSize: 13, fontWeight: 500, color: T.textAmber }}>
                ATOM
              </span>
            </div>
          )}
        </div>

        {/* Standings list */}
        <div className="result-measure" style={{ position: 'relative', zIndex: 1, width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {placements.slice().sort((a, b) => a.place - b.place).map((p) => {
            const isMe = p.userId === myUserId
            const playerName = nameMap[p.userId] ?? p.userId.slice(0, 8)
            const photoUrl = photoMap[p.userId]
            const initials = playerName.split(/[\s_-]+/).filter(Boolean).map(part => part[0] ?? '').join('').slice(0, 2).toUpperCase()
            const placePayout = isMe && myExactPayout
              ? myExactPayout
              : recordedPayout(p.userId)
            return (
              <div
                key={p.userId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 14px',
                  background: isMe ? T.bgPurple : T.cardBg,
                  border: `1px solid ${p.place === 1 ? T.borderBrass : isMe ? T.borderStrong : T.border}`,
                  boxShadow: `inset 0 1px 0 ${T.highlightEdge}`,
                  borderRadius: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <div style={{
                    width: 34,
                    height: 34,
                    borderRadius: '50%',
                    flexShrink: 0,
                    background: isMe ? 'linear-gradient(135deg, #7c3aed 0%, #4338ca 100%)' : medallionGradient(p.userId),
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: `1px solid ${p.place === 1 ? T.borderBrass : T.highlightEdge}`,
                    overflow: 'hidden',
                    fontFamily: T.sans,
                    fontSize: 12,
                    fontWeight: 700,
                    color: T.textPrimary,
                  }}>
                    {photoUrl ? <img src={photoUrl} alt={playerName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : initials}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <div style={{
                      fontFamily: T.sans,
                      fontSize: 14,
                      fontWeight: 600,
                      color: isMe ? T.textPrimary : T.textSecondary,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>
                      {playerName}
                    </div>
                    <div style={{
                      fontFamily: T.mono,
                      fontVariantNumeric: 'tabular-nums',
                      fontSize: 12,
                      fontWeight: 500,
                      color: PLACE_COLORS[p.place - 1] ?? T.textDim,
                    }}>
                      {ordinal(p.place)}
                    </div>
                  </div>
                </div>

                {placePayout && (
                  <div style={{
                    fontFamily: T.mono,
                    fontVariantNumeric: 'tabular-nums',
                    fontSize: 13,
                    fontWeight: 600,
                    color: T.textAmberBright,
                    flexShrink: 0,
                  }}>
                    +{formatAtom(placePayout)} ATOM
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Exact settlement status in words + Back button */}
        <div className="result-measure result-footer" style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
          width: '100%',
        }}>
          <div style={{
            fontFamily: T.sans,
            fontSize: 12,
            fontWeight: 600,
            color: sng?.status === 'finished' ? T.textGreen : sng?.status === 'needs_review' ? T.textAmber : T.textMuted,
          }}>
            {statusLabel(sng?.status)}
          </div>
          <Button onClick={handleBackToLobby} disabled={!settlementComplete}>
            {settlementComplete ? 'Back to lobby' : 'Finalizing…'}
          </Button>
          {sng?.status === 'finished' && (
            <button
              onClick={() => setScreen('hand-history')}
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontFamily: T.sans,
                fontSize: 13,
                fontWeight: 600,
                color: T.textMuted,
                padding: '4px 8px',
                textDecoration: 'underline',
                textUnderlineOffset: 3,
              }}
            >
              View hand history
            </button>
          )}
        </div>
      </div>
    </MotionConfig>
  )
}
