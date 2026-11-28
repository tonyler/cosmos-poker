import { pokerSound } from '../lib/sound.js'
import { useEffect, useState, useCallback, useRef } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { computePayoutPreview } from '../lib/payouts.js'
import { Atom, Button, Screen, card } from '../components/ui/kit.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart } from '../lib/format.js'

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

function ExactAtom({ uatom, size = 15, free = true }: { uatom: string; size?: number; free?: boolean }) {
  if (free && BigInt(uatom) === 0n) return <Atom uatom={uatom} size={size} free />
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 5 }}>
      <Atom uatom={uatom} size={size} free={false} />
      <span style={{ fontFamily: T.mono, fontSize: Math.max(11, size - 3), fontWeight: 500, color: T.textMuted }}>
        ATOM
      </span>
    </span>
  )
}

export function WaitingRoom() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)!
  const me = useStore((s) => s.me)
  const setScreen = useStore((s) => s.setScreen)
  const setLobbyTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)
  const reduce = useReducedMotion()

  const [sng, setSng] = useState<SngInfo | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [busy, setBusy] = useState(false)
  const requestVersionRef = useRef(0)

  const fetchSng = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sng(token, sngId)
      if (requestVersion !== requestVersionRef.current) return
      setLoadError(false)
      setSng(data)

      const tableId = data.startsAt ? data.myTableId : data.status === 'running' && data.myRegistered ? sngId : null
      if (tableId) {
        pokerSound.play('ready', 'table')
        setScreen('table', { sngId, tableId })
      }
      if (data.status === 'cancelled') {
        const started = data.startsAt && new Date(data.startsAt).getTime() <= Date.now()
        showToast(started ? 'Not enough players joined' : 'Cancelled')
        setScreen('lobby')
      }
    } catch {
      if (requestVersion === requestVersionRef.current) setLoadError(true)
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
  const buyInUatom = sng ? BigInt(sng.buyIn) : 0n
  const feeUatom = sng ? BigInt(sng.fee) : 0n
  const required = buyInUatom + feeUatom
  const hasFunds = BigInt(me?.availableBalanceUatom ?? me?.balanceUatom ?? '0') >= required
  const full = sng ? sng.registeredCount >= sng.maxPlayers : false
  const myPrize = sng?.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n ? sng.myPayoutUatom : null

  // Exact prize pool and payout split before registering (DESIGN.md sections 2 & 6.2)
  const recordedPool = sng?.prize_pool_uatom ? BigInt(sng.prize_pool_uatom) : 0n
  const entrantCountForSplit = sng
    ? (isTournament ? Math.max(2, sng.registeredCount) : sng.maxPlayers)
    : 2
  const previewPool = sng && buyInUatom > 0n
    ? (recordedPool > 0n
        ? recordedPool
        : buyInUatom * BigInt(isTournament ? Math.max(1, sng.registeredCount) : sng.maxPlayers))
    : 0n
  const payoutLines = previewPool > 0n ? computePayoutPreview(previewPool, entrantCountForSplit) : []

  let primary: React.ReactNode = null
  if (open && !sng.myRegistered && !full) {
    primary = (
      <Button disabled={busy || !hasFunds} onClick={join}>
        {hasFunds ? (isTournament ? 'Register' : 'Join') : 'Low balance'}
      </Button>
    )
  } else if (open && sng.myRegistered) {
    primary = <Button variant="secondary" disabled={busy} onClick={leave}>Leave</Button>
  }

  return (
    <Screen onBack={back} title={title(sng)}>
      {!sng && loadError && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
          <span role="status" style={{ color: T.textMuted, fontFamily: T.sans, fontSize: 14 }}>
            Couldn't load game info.
          </span>
          <Button variant="secondary" onClick={() => void fetchSng()} style={{ width: 'auto' }}>Retry</Button>
        </div>
      )}
      {!sng && !loadError && (
        <span role="status" style={{ color: T.textMuted, fontFamily: T.sans, fontSize: 14 }}>Loading…</span>
      )}
      {sng && (
        <div className="waiting-details">
          {/* Prize pool hero card for paid games (exact, unanimated ATOM) */}
          {previewPool > 0n && (
            <div style={{
              ...card,
              background: `radial-gradient(ellipse 90% 120% at 50% 0%, rgba(245, 158, 11, 0.16) 0%, ${T.cardBg} 72%)`,
              borderColor: T.borderBrass,
              gap: 10,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 700, color: T.textAmber, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                  {isTournament && open ? 'Current prize pool' : 'Prize pool'}
                </span>
                <ExactAtom uatom={String(previewPool)} size={20} free={false} />
              </div>

              {payoutLines.length > 0 && (
                <div style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  paddingTop: 8,
                  borderTop: `1px solid ${T.borderRow}`,
                }}>
                  {payoutLines.map((line) => (
                    <div
                      key={line.place}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 13,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{
                          fontFamily: T.mono,
                          fontVariantNumeric: 'tabular-nums',
                          fontWeight: 600,
                          color: line.place === 1 ? T.textAmberBright : T.textSecondary,
                          minWidth: 28,
                        }}>
                          {ordinal(line.place)}
                        </span>
                        <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 12, color: T.textMuted }}>
                          {line.pct}%
                        </span>
                      </div>
                      <span style={{
                        fontFamily: T.mono,
                        fontVariantNumeric: 'tabular-nums',
                        fontWeight: 600,
                        color: T.textPrimary,
                      }}>
                        {formatAtom(line.amountUatom)} ATOM
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Game details + live fill progress */}
          <div style={card}>
            {myPrize && <Row label="Your payout"><ExactAtom uatom={myPrize} size={15} free={false} /></Row>}
            <Row label="Buy-in"><ExactAtom uatom={sng.buyIn} size={15} /></Row>
            {feeUatom > 0n && <Row label="Fee"><ExactAtom uatom={sng.fee} size={14} free={false} /></Row>}
            {sng.status === 'needs_review' && <Row label="Game ID" mono>{sng.id.slice(0, 12)}</Row>}
            <Row label="Players" mono>{open || !isTournament ? `${sng.registeredCount} / ${sng.maxPlayers}` : sng.registeredCount}</Row>
            {open && (
              <>
                <div style={{ height: 6, borderRadius: 99, overflow: 'hidden', background: T.rowBg }}>
                  <motion.div
                    initial={reduce ? false : { width: 0 }}
                    animate={{ width: `${Math.min(100, (sng.registeredCount / Math.max(1, sng.maxPlayers)) * 100)}%` }}
                    transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 260, damping: 28 }}
                    style={{ height: '100%', borderRadius: 99, background: `linear-gradient(90deg, ${T.purple}, ${T.amber})` }}
                  />
                </div>
                {sng.myRegistered && sng.registeredCount < sng.maxPlayers && (
                  <div style={{ fontFamily: T.sans, fontSize: 12, color: T.textMuted, textAlign: 'center', paddingTop: 2 }}>
                    Game starts automatically when all seats fill.
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {primary && <div className="menu-action">{primary}</div>}
    </Screen>
  )
}
