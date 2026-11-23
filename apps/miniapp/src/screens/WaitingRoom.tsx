import { useEffect, useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { Atom, Button, Screen, card } from '../components/ui/kit.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart, ordinal } from '../lib/format.js'

function title(sng: SngInfo | null): string {
  if (!sng) return ''
  if (sng.status === 'needs_review') return 'Paused for review'
  if (sng.status === 'starting') return 'Starting…'
  if (!sng.startsAt) return sng.myRegistered ? 'Waiting for players' : 'Table'
  if (sng.status === 'open') return `Starts ${formatStart(sng.startsAt)}`
  if (!sng.myRegistered) return sng.status === 'finished' ? 'Finished' : 'In progress'
  const place = sng.myFinishPlace
  if (place === 1 && sng.status === 'finished') return 'You won'
  if (place) return `You finished ${ordinal(place)}`
  const left = sng.tablesLeft ?? 0
  return left > 0 ? `Waiting for ${left} ${left === 1 ? 'table' : 'tables'}` : 'Next round soon'
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontFamily: T.ui, fontSize: 14 }}>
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

      if (data.startsAt) {
        // A tournament: go to my table whenever I have one.
        if (data.myTableId) setScreen('table', { sngId, tableId: data.myTableId })
      } else if (data.status === 'running' && data.myRegistered) {
        setScreen('table', { sngId, tableId: sngId })
      }
      if (data.status === 'cancelled') {
        // A tournament only cancels itself at its start, for lack of players.
        const started = data.startsAt && new Date(data.startsAt).getTime() <= Date.now()
        showToast(started ? 'Not enough players joined' : 'Cancelled')
        setScreen('lobby')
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

  const isTournament = Boolean(sng?.startsAt)
  const back = () => {
    if (isTournament) setLobbyTab('tournaments')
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
  const cancel = () => act(() => api.cancelSng(token, sngId), 'Couldn’t cancel', back)

  const open = sng?.status === 'open'
  const required = sng ? BigInt(sng.buyIn) + BigInt(sng.fee) : 0n
  const hasFunds = BigInt(me?.availableBalanceUatom ?? me?.balanceUatom ?? '0') >= required
  const full = sng ? sng.registeredCount >= sng.maxPlayers : false
  const prize = sng?.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n ? sng.myPayoutUatom : null

  let primary: React.ReactNode = null
  if (open && !sng.myRegistered && !full) {
    primary = hasFunds
      ? <Button disabled={busy} onClick={join}>{isTournament ? 'Register' : 'Join'}</Button>
      : <Button onClick={() => setScreen('wallet')}>Deposit to join</Button>
  } else if (open && sng.myRegistered) {
    primary = <Button variant="secondary" disabled={busy} onClick={leave}>Leave</Button>
  }
  const payouts = sng?.payouts ?? []

  return (
    <Screen onBack={back} title={title(sng)}>
      {sng && (
        <>
          <div style={card}>
            {prize && <Row label="Prize"><Atom uatom={prize} size={15} /></Row>}
            <Row label="Buy-in"><Atom uatom={sng.buyIn} size={15} /></Row>
            {sng.status === 'needs_review' && <Row label="Ref"><span style={{ fontFamily: T.mono }}>{sng.id.slice(0, 12)}</span></Row>}
            <Row label="Players"><span style={{ fontFamily: T.mono, fontWeight: 500 }}>{open || !isTournament ? `${sng.registeredCount} / ${sng.maxPlayers}` : sng.registeredCount}</span></Row>
            {open && (
              <div style={{ height: 6, borderRadius: 99, overflow: 'hidden', background: 'rgba(255,255,255,0.08)' }}>
                <motion.div initial={{ width: 0 }} animate={{ width: `${Math.min(100, (sng.registeredCount / Math.max(1, sng.maxPlayers)) * 100)}%` }} transition={{ duration: 0.35 }} style={{ height: '100%', borderRadius: 99, background: T.purple }} />
              </div>
            )}
          </div>
          {payouts.length > 0 && !prize && (
            <div style={card}>
              {payouts.map((p) => <Row key={p.place} label={ordinal(p.place)}><Atom uatom={p.amountUatom} size={15} free={false} /></Row>)}
            </div>
          )}
          {primary && <div style={{ display: 'flex' }}>{primary}</div>}
          {me?.isAdmin && open && <div style={{ display: 'flex', marginTop: 'auto' }}><Button variant="danger" disabled={busy} onClick={cancel}>Cancel game</Button></div>}
        </>
      )}
    </Screen>
  )
}
