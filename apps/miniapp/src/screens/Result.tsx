import { useEffect, useState, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { ordinal } from '../lib/atoms.js'
import { Atom, Button } from '../components/ui/kit.js'
import { medallionGradient } from '../components/table/Seat.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'

const PLACE_COLORS = [T.textAmberBright, T.textSecondary, T.textAmber, T.textMuted, T.textDim, T.textDim]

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
        background: won
          ? `radial-gradient(ellipse 80% 42% at 50% 6%, rgba(245, 158, 11, 0.24) 0%, ${T.base} 56%)`
          : `radial-gradient(ellipse 80% 40% at 50% 0%, rgba(22, 97, 77, 0.28) 0%, ${T.base} 54%)`,
        paddingTop: 'max(40px, calc(env(safe-area-inset-top) + 24px))',
        paddingLeft: 20,
        paddingRight: 20,
        paddingBottom: 'max(36px, calc(env(safe-area-inset-bottom) + 20px))',
        gap: 22,
      }}
    >
      {/* Hero outcome — bold typography + warm gold spotlight, no emoji chrome */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
        <div style={{
          fontFamily: T.syne,
          fontSize: won ? 30 : 24,
          fontWeight: 800,
          letterSpacing: '-0.02em',
          color: won ? T.textAmberBright : T.textPrimary,
          textAlign: 'center',
        }}>
          {won ? 'You won' : myPlace ? `Finished ${ordinal(myPlace)}` : 'Game over'}
        </div>

        {settlementComplete && sng.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n && (
          <div style={{
            padding: '8px 16px',
            borderRadius: 999,
            background: T.bgAmber,
            border: `1px solid ${T.borderBrass}`,
          }}>
            <Atom uatom={sng.myPayoutUatom} size={22} free={false} />
          </div>
        )}
      </div>

      {/* Standings list */}
      <div style={{ width: '100%', maxWidth: 335, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {placements.slice().sort((a, b) => a.place - b.place).map((p) => {
          const isMe = p.userId === myUserId
          const playerName = nameMap[p.userId] ?? p.userId.slice(0, 8)
          const photoUrl = photoMap[p.userId]
          const initials = playerName.split(/[\s_-]+/).filter(Boolean).map(part => part[0] ?? '').join('').slice(0, 2).toUpperCase()
          return (
            <div
              key={p.userId}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                background: isMe ? T.bgPurple : T.cardBg,
                border: `1px solid ${isMe ? T.borderStrong : T.border}`,
                borderRadius: 14,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
                <div style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 600, color: isMe ? T.textPrimary : T.textSecondary }}>
                  {playerName}
                </div>
              </div>
              <div style={{
                fontFamily: T.mono,
                fontVariantNumeric: 'tabular-nums',
                fontSize: 13,
                fontWeight: 600,
                color: PLACE_COLORS[p.place - 1] ?? T.textDim,
              }}>
                {ordinal(p.place)}
              </div>
            </div>
          )
        })}
      </div>

      <div style={{ display: 'flex', width: '100%', maxWidth: 335, marginTop: 'auto' }}>
        <Button onClick={handleBackToLobby} disabled={!settlementComplete}>
          {settlementComplete ? 'Back to lobby' : 'Finalizing…'}
        </Button>
      </div>
    </div>
  )
}
