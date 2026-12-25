import { useEffect, useState, useCallback, useRef } from 'react'
import { MotionConfig, motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { medallionGradient } from '../components/table/Seat.js'
import { Row, Tile } from '../lounge/ui.js'
import type { SngInfo } from '../types.js'
import { getCoinDenom } from '../lib/network.js'

// Falling gold coins (transform + opacity only; skipped when reduced-motion is set)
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

export function GoldSparks() {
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
            width: s.size * 4,
            height: s.size * 4,
            borderRadius: '50%',
            background: 'radial-gradient(circle at 35% 30%, #fff6cf, #f4c04e 45%, #9a6408)',
            boxShadow: '0 0 10px rgba(244, 192, 78, 0.8), inset 0 0 0 2px rgba(120, 72, 0, 0.6)',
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
      <div className="lg lg-page" data-screen="result">
        {won && <GoldSparks />}
        <div className="lg-body">
          <div className="lg-col">
            <div className="lg-outcome">
              <h1 data-won={won || undefined}>{won ? 'You won' : myPlace ? `Finished ${ordinal(myPlace)}` : 'Game over'}</h1>
              <div className="lg-chips">
                {myExactPayout && <span className="lg-chip lg-chip--sun">+{formatAtom(myExactPayout)} {getCoinDenom()}</span>}
                <span className="lg-chip" role="status">{statusLabel(sng?.status)}</span>
              </div>
            </div>

            <ol className="lg-lines">
              {placements.slice().sort((a, b) => a.place - b.place).map((p) => {
                const isMe = p.userId === myUserId
                const playerName = nameMap[p.userId] ?? p.userId.slice(0, 8)
                const photoUrl = photoMap[p.userId]
                const initials = playerName.split(/[\s_-]+/).filter(Boolean).map(part => part[0] ?? '').join('').slice(0, 2).toUpperCase()
                // My own payout is already the big chip above.
                const placePayout = isMe && myExactPayout ? null : recordedPayout(p.userId)
                return (
                  <li key={p.userId} data-me={isMe || undefined}>
                    <span className="lg-place" data-place={p.place} aria-label={ordinal(p.place)}>{p.place}</span>
                    <span className="lg-avatar" style={{ background: medallionGradient(p.userId), color: '#fff8ec' }} aria-hidden>
                      {photoUrl ? <img src={photoUrl} alt="" /> : initials}
                    </span>
                    <span className="lg-name">{playerName}</span>
                    {placePayout && <span className="lg-amount">+{formatAtom(placePayout)} {getCoinDenom()}</span>}
                  </li>
                )
              })}
            </ol>

            <div className="lg-foot">
              {sng?.status === 'finished' && (
                <Row title="Hand history" lead={<Tile icon="clock" />} onClick={() => setScreen('hand-history')} />
              )}
              <Row
                title={settlementComplete ? 'Back to lobby' : 'Finalizing…'}
                lead={<Tile icon="check" />}
                tone="main"
                disabled={!settlementComplete}
                onClick={handleBackToLobby}
              />
            </div>
          </div>
        </div>
      </div>
    </MotionConfig>
  )
}
