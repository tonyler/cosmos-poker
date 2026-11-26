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
  if (!sng.startsAt) return sng.myRegistered ? 'Waiting for players' : 'Sit & Go'
  if (sng.status === 'open') return `Starts ${formatStart(sng.startsAt)}`
  if (!sng.myRegistered) return sng.status === 'finished' ? 'Finished' : 'In progress'
  const place = sng.myFinishPlace
  if (place === 1 && sng.status === 'finished') return 'You won'
  if (place) return `You finished ${ordinal(place)}`
  const left = sng.tablesLeft ?? 0
  return left > 0 ? `Waiting for ${left} ${left === 1 ? 'table' : 'tables'}` : 'Next round soon'
}

function Row({ label, mono = false, children }: { label: string; mono?: boolean; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontFamily: T.sans, fontSize: 14 }}>
      <span style={{ color: T.textMuted, fontWeight: 500 }}>{label}</span>
      <span style={{
        color: T.textPrimary,
        fontFamily: mono ? T.mono : T.sans,
        fontVariantNumeric: mono ? 'tabular-nums' : undefined,
        fontWeight: 600,
        textAlign: 'right',
      }}>
        {children}
      </span>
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
        if (data.myTableId) setScreen('table', { sngId, tableId: data.myTableId })
      } else if (data.status === 'running' && data.myRegistered) {
        setScreen('table', { sngId, tableId: sngId })
      }
      if (data.status === 'cancelled') {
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

  const open = sng?.status === 'open'
  const required = sng ? BigInt(sng.buyIn) + BigInt(sng.fee) : 0n
  const hasFunds = BigInt(me?.availableBalanceUatom ?? me?.balanceUatom ?? '0') >= required
  const full = sng ? sng.registeredCount >= sng.maxPlayers : false
  const prize = sng?.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n ? sng.myPayoutUatom : null

  let primary: React.ReactNode = null
  if (open && !sng.myRegistered && !full) {
    primary = <Button disabled={busy || !hasFunds} onClick={join}>{hasFunds ? (isTournament ? 'Register' : 'Join') : 'Low balance'}</Button>
  } else if (open && sng.myRegistered) {
    primary = <Button variant="secondary" disabled={busy} onClick={leave}>Leave</Button>
  }

  return (
    <Screen onBack={back} title={title(sng)}>
      {sng && (
        <>
          <div style={card}>
            {prize && <Row label="Prize"><Atom uatom={prize} size={16} /></Row>}
            <Row label="Buy-in"><Atom uatom={sng.buyIn} size={16} /></Row>
            {sng.status === 'needs_review' && <Row label="Ref" mono>{sng.id.slice(0, 12)}</Row>}
            <Row label="Players" mono>{open || !isTournament ? `${sng.registeredCount} / ${sng.maxPlayers}` : sng.registeredCount}</Row>
            {open && (
              <div style={{ height: 6, borderRadius: 99, overflow: 'hidden', background: T.rowBg }}>
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min(100, (sng.registeredCount / Math.max(1, sng.maxPlayers)) * 100)}%` }}
                  transition={{ type: 'spring', stiffness: 260, damping: 28 }}
                  style={{ height: '100%', borderRadius: 99, background: `linear-gradient(90deg, ${T.purple}, ${T.amber})` }}
                />
              </div>
            )}
          </div>
          {primary && <div style={{ display: 'flex' }}>{primary}</div>}
        </>
      )}
    </Screen>
  )
}
