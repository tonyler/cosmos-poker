import { useEffect, useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'

const PLACE_LABELS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th']
const PLACE_COLORS = ['#f59e0b', '#9ca3af', '#92400e', '#6b7280', '#4b5563', '#374151']
const MEDAL_BG = [
  'linear-gradient(135deg, #f59e0b, #fcd34d)',
  'linear-gradient(135deg, #8a929e, #cbd5e1)',
  'linear-gradient(135deg, #92400e, #b45309)',
]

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
    // The table engine sends its finished state just before settlement is
    // persisted. Keep checking until the SNG reaches its terminal state so a
    // player cannot immediately create a table while still marked active.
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
    // Refresh the balance and active-game flag after settlement has completed.
    api.me(token).then(setMe).catch(() => {})
  }

  const eventSettlement = sng?.tournamentType === 'event' && sng.status === 'finished'
  const placements = eventSettlement ? [] : view?.finishPlacements ?? []
  const myUserId = view?.myUserId

  const myPlacement = placements.find((p) => p.userId === myUserId)
  const myPlace = eventSettlement ? sng.myFinishPlace ?? null : myPlacement?.place ?? null
  const placeLabel = (place: number) => PLACE_LABELS[place - 1] ?? `#${place}`

  return (
    <div
      style={{
        height: '100%',
        boxSizing: 'border-box',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-start',
        background: '#0d0b1e',
        padding: '28px 24px 40px',
        paddingBottom: 'max(40px, calc(env(safe-area-inset-bottom) + 24px))',
        gap: 24,
      }}
    >
      {/* Hero */}
      {myPlace === 1 ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <motion.div
            animate={{ scale: [1, 1.06, 1], boxShadow: ['0 0 0px rgba(245,158,11,0)', '0 0 28px rgba(245,158,11,0.35)', '0 0 0px rgba(245,158,11,0)'] }}
            transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
            style={{
              width: 72, height: 72, borderRadius: '50%',
              background: 'rgba(245,158,11,0.12)',
              border: '2px solid rgba(245,158,11,0.4)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 38,
            }}
          >
            🏆
          </motion.div>
          <div style={{ fontFamily: T.syne, fontSize: 28, fontWeight: 800, color: T.textAmber, textAlign: 'center' }}>
            You Won!
          </div>
        </div>
      ) : (
        <div style={{ fontFamily: T.syne, fontSize: 24, fontWeight: 800, color: T.textPrimary, textAlign: 'center' }}>
          {myPlace ? `You finished ${placeLabel(myPlace)}` : 'Tournament Over'}
        </div>
      )}

      {/* Placements list */}
      {eventSettlement && myPlace !== null && (
        <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textSecondary, textAlign: 'center' }}>
          {sng.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n
            ? `Prize: ${formatAtom(sng.myPayoutUatom)} ATOM`
            : 'Thanks for playing'}
        </div>
      )}
      <div
        style={{
          width: '100%',
          maxWidth: 320,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {placements.slice().sort((a, b) => a.place - b.place).map((p) => {
          const isMe = p.userId === myUserId
          const playerName = nameMap[p.userId] ?? p.userId.slice(0, 8)
          const photoUrl = photoMap[p.userId]
          return (
            <div
              key={p.userId}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                background: isMe ? T.bgPurple : T.rowBg,
                border: `1px solid ${isMe ? T.borderStrong : T.borderRow}`,
                borderRadius: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {/* Telegram profile photo, with initials when no photo is available. */}
                <div style={{
                  width: 34, height: 34, borderRadius: '50%', flexShrink: 0,
                  background: p.place <= 3 ? MEDAL_BG[p.place - 1] : 'linear-gradient(135deg, #374151, #1f2937)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  border: p.place <= 3 ? `2px solid ${PLACE_COLORS[p.place - 1]}` : `1px solid ${T.borderRow}`,
                  overflow: 'hidden', fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: T.textPrimary,
                }}>
                  {photoUrl ? <img src={photoUrl} alt={playerName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : playerName.split(' ').map(part => part[0] ?? '').join('').slice(0, 2).toUpperCase()}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: isMe ? T.textPurple : T.textSecondary }}>
                    {playerName}
                  </div>
                  <div style={{ fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: PLACE_COLORS[p.place - 1] ?? T.textDim }}>
                    {placeLabel(p.place)}
                  </div>
                </div>
              </div>

              {(() => {
                const payout = sng?.payouts?.find((pay) => pay.place === p.place)
                if (payout) return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <AtomLogo size={12} style={{ color: T.textAmber } as React.CSSProperties} />
                    <span style={{ fontFamily: T.mono, fontSize: 12, fontWeight: 700, color: T.textAmber }}>
                      +{formatAtom(payout.amountUatom)}
                    </span>
                  </div>
                )
                return <span style={{ fontFamily: T.syne, fontSize: 13, color: T.textDim }}>-</span>
              })()}
            </div>
          )
        })}
      </div>

      <button
        onClick={handleBackToLobby}
        disabled={!settlementComplete}
        style={{ width: '100%', maxWidth: 320, minHeight: 48, borderRadius: 12, border: '1px solid rgba(167,139,250,0.6)', background: '#24134e', color: '#fff', fontSize: 13, fontFamily: T.syne, fontWeight: 700, cursor: settlementComplete ? 'pointer' : 'default', opacity: settlementComplete ? 1 : 0.5 }}
      >
        {settlementComplete ? 'Back to Lobby' : 'Finalizing results…'}
      </button>
    </div>
  )
}
