import { useEffect, useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatAtom } from '../lib/atoms.js'
import { formatStart, ordinal } from '../lib/format.js'

export function WaitingRoom() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)!
  const setScreen = useStore((s) => s.setScreen)
  const showToast = useStore((s) => s.showToast)

  const [sng, setSng] = useState<SngInfo | null>(null)
  const requestVersionRef = useRef(0)

  const fetchSng = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sng(token, sngId) as SngInfo
      if (requestVersion !== requestVersionRef.current) return
      setSng(data)

      if (data.startsAt) {
        if (data.myTableId) setScreen('table', { sngId, tableId: data.myTableId })
      } else if (data.status === 'running') {
        setScreen('table', { sngId, tableId: sngId })
      }
      if (data.status === 'cancelled') {
        // A tournament only cancels itself at its start, for lack of players.
        const started = data.startsAt && new Date(data.startsAt).getTime() <= Date.now()
        showToast(started ? 'Not enough players joined' : 'Cancelled')
        setScreen('lobby')
      }
      // needs_review: stop polling, show dedicated screen below
    } catch {
      // poll silently
    }
  }, [token, sngId, setScreen, showToast])

  useEffect(() => {
    void fetchSng()
    const id = setInterval(fetchSng, 2500)
    return () => {
      clearInterval(id)
      // Invalidate a request that resolves after this screen unmounts.
      requestVersionRef.current += 1
    }
  }, [fetchSng])

  const filled = sng ? sng.registeredCount : 0
  const max = sng ? sng.maxPlayers : 6
  const needsReview = sng?.status === 'needs_review'
  const open = !sng || sng.status === 'open'
  const showCount = open || !sng?.startsAt
  const place = sng?.myFinishPlace ?? null
  const prize = sng?.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n ? sng.myPayoutUatom : null
  const tablesLeft = sng?.tablesLeft ?? 0
  const title = !sng?.startsAt ? 'Waiting for players'
    : open ? `Starts ${formatStart(sng.startsAt)}`
      : !sng.myRegistered ? (sng.status === 'finished' ? 'Finished' : 'In progress')
        : place === 1 && sng.status === 'finished' ? 'You won'
          : place ? `You finished ${ordinal(place)}`
            : tablesLeft > 0 ? `Waiting for ${tablesLeft} ${tablesLeft === 1 ? 'table' : 'tables'}`
              : 'Next round soon'

  const handleLeave = async () => {
    try {
      await api.unregister(token, sngId)
      setScreen('lobby')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not leave')
    }
  }
  if (needsReview) {
    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: T.base,
          gap: 0,
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div style={{
          background: T.bgAmber,
          border: `1px solid ${T.borderAmber}`,
          borderRadius: 16,
          padding: '28px 24px',
          maxWidth: 320,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 16,
        }}>
          <div style={{ fontSize: 32 }}>⚠</div>
          <div style={{ fontFamily: T.syne, fontSize: 18, fontWeight: 800, color: T.textAmber }}>
            Game paused for review
          </div>
          <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted, lineHeight: 1.6 }}>
            Your funds are protected. We'll update you here once the review is complete.
          </div>
          <div style={{ fontFamily: T.mono, fontSize: 13, color: T.textDim }}>
            Ref: {sngId.slice(0, 12)}
          </div>
          <button
            onClick={() => void fetchSng()}
            style={{
              background: 'transparent',
              border: `1px solid ${T.borderAmber}`,
              color: T.textAmber,
              fontFamily: T.syne,
              fontSize: 13,
              fontWeight: 700,
              padding: '10px 24px',
              borderRadius: 10,
              cursor: 'pointer',
              width: '100%',
            }}
          >
            Refresh
          </button>
        </div>
      </div>
    )
  }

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
        gap: 24,
        padding: '28px 24px 40px',
        paddingBottom: 'max(40px, calc(env(safe-area-inset-bottom) + 24px))',
      }}
    >
      <div style={{ fontFamily: T.syne, fontSize: 22, fontWeight: 800, color: T.textPrimary, textAlign: 'center' }}>
        {title}
      </div>

      {prize && (
        <div style={{ fontFamily: T.mono, fontSize: 18, color: T.textAmber }}>+{formatAtom(prize)} ATOM</div>
      )}

      {showCount && <div style={{ width: '100%', maxWidth: 330, background: T.rowBg, border: `1px solid ${T.borderRow}`, borderRadius: 12, padding: '12px 14px', boxSizing: 'border-box' }}>
        <div style={{ textAlign: 'center', fontFamily: T.mono, fontSize: 13, color: T.textSecondary }}>
          {filled} / {max}
        </div>
        <div style={{ marginTop: 9, height: 8, borderRadius: 99, overflow: 'hidden', background: 'rgba(255,255,255,0.08)' }}>
          <motion.div initial={{ width: 0 }} animate={{ width: `${max > 0 ? Math.min(100, (filled / max) * 100) : 0}%` }} transition={{ duration: 0.35 }} style={{ height: '100%', borderRadius: 99, background: T.purple }} />
        </div>
      </div>}

      <button
        onClick={() => setScreen('lobby')}
        style={{
          background: 'transparent',
          border: `1px solid ${T.border}`,
          color: T.textMuted,
          fontFamily: T.syne,
          fontSize: 13,
          fontWeight: 700,
          padding: '10px 28px',
          borderRadius: 10,
          cursor: 'pointer',
          transition: 'border-color 0.15s, color 0.15s',
        }}
      >
        Back to lobby
      </button>

      {open && sng?.myRegistered && (
        <button
          onClick={handleLeave}
          style={{ background: 'transparent', border: 'none', color: T.textMuted, fontFamily: T.syne, fontSize: 13, fontWeight: 700, padding: '4px 12px', cursor: 'pointer' }}
        >
          Leave
        </button>
      )}
    </div>
  )
}
