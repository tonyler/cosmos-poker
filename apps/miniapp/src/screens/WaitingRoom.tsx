import { useEffect, useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'

export function WaitingRoom() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)!
  const setScreen = useStore((s) => s.setScreen)
  const setLobbyTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)

  const [sng, setSng] = useState<SngInfo | null>(null)
  const [leaving, setLeaving] = useState(false)
  const requestVersionRef = useRef(0)

  const fetchSng = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sng(token, sngId) as SngInfo
      if (requestVersion !== requestVersionRef.current) return
      setSng(data)

      if (data.status === 'running') {
        if (data.tournamentType === 'event') {
          const active = await api.activeTournamentTable(token, sngId).catch(() => null)
          if (active) setScreen('table', { sngId, tableId: active.tableId })
        } else {
          setScreen('table', { sngId, tableId: sngId })
        }
      } else if (data.status === 'cancelled') {
        showToast('Tournament cancelled')
        setScreen('lobby')
      } else if (data.status === 'finished' && data.tournamentType === 'event') {
        setScreen('result', { sngId })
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
  const isEvent = sng?.tournamentType === 'event'
  const tournamentProgress = sng?.tournamentProgress
  const statusMessage = tournamentProgress === 'advanced_waiting'
    ? 'You advanced. We’ll seat you as soon as every table in this phase has finished.'
    : tournamentProgress === 'eliminated'
      ? 'You did not advance. You can follow the tournament here until final results are ready.'
      : null
  const checkInWindow = sng?.checkinOpensAt && sng?.checkinClosesAt
    ? `${new Date(sng.checkinOpensAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} – ${new Date(sng.checkinClosesAt).toLocaleTimeString([], { timeStyle: 'short' })}`
    : null

  const handleBackToLobby = () => {
    // Returning to the lobby never changes a tournament registration.
    setLobbyTab('tournaments')
    setScreen('lobby')
  }

  const handleCheckIn = async () => {
    setLeaving(true)
    try {
      await api.checkIn(token, sngId)
      showToast('Checked in — your table will be assigned when check-in closes')
      void fetchSng()
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to check in')
    } finally { setLeaving(false) }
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
        {isEvent
          ? sng?.status === 'checkin' ? sng.myCheckedIn ? 'You’re checked in' : 'Check in to play'
            : tournamentProgress === 'advanced_waiting' ? 'You advanced!'
              : tournamentProgress === 'eliminated' ? 'Your tournament is over'
                : 'Tournament lobby'
          : 'Waiting for players'}
      </div>

      {sng && (
        <div style={{ fontFamily: T.syne, fontSize: 12, color: T.textPurple, fontWeight: 700, textAlign: 'center' }}>
          {isEvent ? 'Your entry is paid. Check in on time to be seated.' : 'Your seat is reserved'} · Buy-in: {BigInt(sng.buyIn) === 0n ? 'Free' : `${formatAtom(sng.buyIn)} ATOM`}
        </div>
      )}

      {isEvent && <div style={{ width: '100%', maxWidth: 330, background: T.cardBg, border: `1px solid ${T.border}`, borderRadius: 13, padding: '12px 14px', boxSizing: 'border-box' }}>
        <div style={{ fontFamily: T.syne, fontSize: 12, color: T.textPurple, fontWeight: 800, letterSpacing: '.07em' }}>TOURNAMENT SCHEDULE</div>
        <div style={{ marginTop: 6, fontFamily: T.syne, fontSize: 12, color: T.textSecondary }}>{sng?.scheduledStartAt ? `Starts ${new Date(sng.scheduledStartAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'Start time pending'}</div>
        {checkInWindow && <div style={{ marginTop: 4, fontFamily: T.syne, fontSize: 13, color: T.textMuted }}>Check-in: {checkInWindow}</div>}
      </div>}

      <div style={{ width: '100%', maxWidth: 330, background: T.rowBg, border: `1px solid ${T.borderRow}`, borderRadius: 12, padding: '12px 14px', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: T.syne, fontSize: 12, fontWeight: 800, color: T.textSecondary }}>
          <span>REGISTERED</span><span>{filled} / {max}</span>
        </div>
        <div style={{ marginTop: 9, height: 8, borderRadius: 99, overflow: 'hidden', background: 'rgba(255,255,255,0.08)' }}>
          <motion.div initial={{ width: 0 }} animate={{ width: `${max > 0 ? Math.min(100, (filled / max) * 100) : 0}%` }} transition={{ duration: 0.35 }} style={{ height: '100%', borderRadius: 99, background: T.purple }} />
        </div>
      </div>

      {statusMessage && <div style={{ width: '100%', maxWidth: 330, boxSizing: 'border-box', background: tournamentProgress === 'advanced_waiting' ? T.bgPurple : T.rowBg, border: `1px solid ${tournamentProgress === 'advanced_waiting' ? T.borderStrong : T.borderRow}`, borderRadius: 12, padding: '13px 14px', fontFamily: T.syne, fontSize: 13, color: tournamentProgress === 'advanced_waiting' ? T.textPurple : T.textSecondary, lineHeight: 1.45, textAlign: 'center' }}>{statusMessage}</div>}

      {sng?.tournamentType === 'event' && sng.status === 'checkin' && (
        <button onClick={handleCheckIn} disabled={leaving || sng.myCheckedIn} style={{ background: sng.myCheckedIn ? T.bgPurple : T.purple, border: sng.myCheckedIn ? `1px solid ${T.borderStrong}` : 'none', color: '#fff', fontFamily: T.syne, fontSize: 13, fontWeight: 800, padding: '10px 28px', borderRadius: 10, cursor: leaving || sng.myCheckedIn ? 'default' : 'pointer' }}>
          {sng.myCheckedIn ? '✓ Checked in' : leaving ? 'Checking in…' : 'Check in to play'}
        </button>
      )}

      <button
        onClick={handleBackToLobby}
        disabled={leaving}
        style={{
          background: 'transparent',
          border: `1px solid ${T.border}`,
          color: T.textMuted,
          fontFamily: T.syne,
          fontSize: 13,
          fontWeight: 700,
          padding: '10px 28px',
          borderRadius: 10,
          cursor: leaving ? 'not-allowed' : 'pointer',
          transition: 'border-color 0.15s, color 0.15s',
        }}
      >
        Back to lobby
      </button>
    </div>
  )
}
