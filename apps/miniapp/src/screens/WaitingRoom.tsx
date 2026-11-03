import { useEffect, useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { Atom, Button, Screen, card } from '../components/ui/kit.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const dateTime = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function title(sng: SngInfo | null): string {
  if (!sng) return ''
  if (sng.status === 'needs_review') return 'Paused for review'
  if (sng.status === 'starting') return 'Starting…'
  if (sng.tournamentType !== 'event') return sng.myRegistered ? 'Waiting for players' : 'Sit & Go'
  if (sng.tournamentProgress === 'advanced_waiting') return 'You advanced!'
  if (sng.tournamentProgress === 'eliminated') return 'You’re out'
  if (sng.status === 'checkin') return sng.myCheckedIn ? 'Checked in' : 'Check in'
  return 'Tournament'
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontFamily: T.syne, fontSize: 14 }}>
      <span style={{ color: T.textMuted }}>{label}</span>
      <span style={{ color: T.textSecondary, fontWeight: 700, textAlign: 'right' }}>{children}</span>
    </div>
  )
}

export function WaitingRoom() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)!
  const me = useStore((s) => s.me)
  const setScreen = useStore((s) => s.setScreen)
  const setLobbyTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)

  const [sng, setSng] = useState<SngInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const requestVersionRef = useRef(0)

  const fetchSng = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sng(token, sngId)
      if (requestVersion !== requestVersionRef.current) return
      setSng(data)

      if (data.status === 'running' && data.myRegistered) {
        if (data.tournamentType === 'event') {
          const active = await api.activeTournamentTable(token, sngId).catch(() => null)
          if (active) setScreen('table', { sngId, tableId: active.tableId })
        } else {
          setScreen('table', { sngId, tableId: sngId })
        }
      } else if (data.status === 'cancelled') {
        showToast('Cancelled')
        setScreen('lobby')
      } else if (data.status === 'finished' && data.tournamentType === 'event') {
        setScreen('result', { sngId })
      }
    } catch {
      // next poll retries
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

  const isEvent = sng?.tournamentType === 'event'
  const back = () => {
    if (isEvent) setLobbyTab('tournaments')
    setScreen('lobby')
  }

  const act = async (fn: () => Promise<unknown>, fallback: string, then?: () => void) => {
    setBusy(true)
    try {
      await fn()
      if (then) then()
      else await fetchSng()
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : fallback)
    } finally {
      setBusy(false)
    }
  }

  const join = () => act(() => api.register(token, sngId), 'Couldn’t join')
  const leave = () => act(() => api.unregister(token, sngId), 'Couldn’t leave', back)
  const checkIn = () => act(() => api.checkIn(token, sngId), 'Couldn’t check in')

  const registrationOpen = sng?.status === 'open'
    && (!sng.registrationClosesAt || new Date(sng.registrationClosesAt).getTime() > Date.now())
  const required = sng ? BigInt(sng.buyIn) + BigInt(sng.fee) : 0n
  const hasFunds = BigInt(me?.availableBalanceUatom ?? me?.balanceUatom ?? '0') >= required
  const full = sng ? sng.registeredCount >= sng.maxPlayers : false

  let primary: React.ReactNode = null
  if (sng?.status === 'checkin' && sng.myRegistered) {
    primary = <Button disabled={busy || sng.myCheckedIn} onClick={checkIn}>{sng.myCheckedIn ? '✓ Checked in' : 'Check in'}</Button>
  } else if (registrationOpen && !sng.myRegistered && !full) {
    primary = <Button disabled={busy || !hasFunds} onClick={join}>{hasFunds ? (isEvent ? 'Register' : 'Join') : 'Insufficient funds'}</Button>
  } else if (registrationOpen && sng.myRegistered) {
    primary = <Button variant="secondary" disabled={busy} onClick={leave}>Leave</Button>
  }

  return (
    <Screen onBack={back} title={title(sng)}>
      {sng && (
        <>
          <div style={card}>
            <Row label="Buy-in"><Atom uatom={sng.buyIn} size={15} /></Row>
            {isEvent && sng.scheduledStartAt && <Row label="Starts">{dateTime(sng.scheduledStartAt)}</Row>}
            {isEvent && sng.checkinOpensAt && sng.checkinClosesAt && <Row label="Check-in">{time(sng.checkinOpensAt)}–{time(sng.checkinClosesAt)}</Row>}
            {sng.status === 'needs_review' && <Row label="Ref"><span style={{ fontFamily: T.mono }}>{sng.id.slice(0, 12)}</span></Row>}
            <Row label="Players">{sng.registeredCount} / {sng.maxPlayers}</Row>
            <div style={{ height: 6, borderRadius: 99, overflow: 'hidden', background: 'rgba(255,255,255,0.08)' }}>
              <motion.div initial={{ width: 0 }} animate={{ width: `${Math.min(100, (sng.registeredCount / Math.max(1, sng.maxPlayers)) * 100)}%` }} transition={{ duration: 0.35 }} style={{ height: '100%', borderRadius: 99, background: T.purple }} />
            </div>
          </div>
          {primary && <div style={{ display: 'flex' }}>{primary}</div>}
        </>
      )}
    </Screen>
  )
}
