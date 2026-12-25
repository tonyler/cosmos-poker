import { pokerSound } from '../lib/sound.js'
import { useEffect, useState, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { computePayoutPreview } from '../lib/payouts.js'
import { BackHeader, Hero, PayingRow, Row, Tile } from '../lounge/ui.js'
import { useWalletEscrow } from '../lounge/useWalletEscrow.js'
import type { SngInfo } from '../types.js'
import { getCoinDenom } from '../lib/network.js'
function title(sng: SngInfo | null): string {
  if (!sng) return ''
  if (sng.status === 'needs_review') return 'Paused for review'
  if (sng.status === 'starting') return 'Starting…'
  if (!sng.myRegistered) return sng.status === 'finished' ? 'Finished' : 'Sit & Go'
  const place = sng.myFinishPlace
  if (place === 1 && sng.status === 'finished') return 'You won'
  if (place) return `You finished ${ordinal(place)}`
  return sng.myRegistered ? 'Waiting for players' : 'Sit & Go'
}

export function WaitingRoom() {
  const token = useStore((s) => s.token)!
  const sngId = useStore((s) => s.sngId)!
  const setScreen = useStore((s) => s.setScreen)
  const showToast = useStore((s) => s.showToast)
  const paidOpen = useWalletEscrow()

  const [sng, setSng] = useState<SngInfo | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [busy, setBusy] = useState(false)
  const paying = useStore((s) => s.paying)
  const actingRef = useRef(false)
  const requestVersionRef = useRef(0)

  const fetchSng = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sng(token, sngId)
      if (requestVersion !== requestVersionRef.current) return
      setLoadError(false)
      setSng(data)

      if (data.status === 'running' && data.myRegistered) {
        pokerSound.play('ready', 'table')
        setScreen('table', { sngId, tableId: sngId })
      }
      if (data.status === 'cancelled') {
        showToast('Cancelled')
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

  const back = () => setScreen('lobby')

  const act = async (fn: () => Promise<unknown>, fallback: string, then?: () => void) => {
    if (actingRef.current) return
    actingRef.current = true
    setBusy(true)
    try {
      await fn()
      if (then) then()
      else await fetchSng()
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : fallback)
    } finally {
      actingRef.current = false
      setBusy(false)
      useStore.setState({ paying: false })
    }
  }

  const join = () => {
    useStore.setState({ paying: required > 0n })
    void act(() => api.register(token, sngId), 'Couldn’t join')
  }
  const leave = () => void act(() => api.unregister(token, sngId), 'Couldn’t leave', back)

  const open = sng?.status === 'open'
  const buyInUatom = sng ? BigInt(sng.buyIn) : 0n
  const feeUatom = sng ? BigInt(sng.fee) : 0n
  const required = buyInUatom + feeUatom
  const canPay = required === 0n || paidOpen
  const full = sng ? sng.registeredCount >= sng.maxPlayers : false
  const myPrize = sng?.myPayoutUatom && BigInt(sng.myPayoutUatom) > 0n ? sng.myPayoutUatom : null

  // Exact prize pool and payout split before registering (DESIGN.md sections 2 & 6.2)
  const recordedPool = sng?.prize_pool_uatom ? BigInt(sng.prize_pool_uatom) : 0n
  const entrantCountForSplit = sng?.maxPlayers ?? 2
  const previewPool = sng && buyInUatom > 0n
    ? (recordedPool > 0n ? recordedPool : buyInUatom * BigInt(sng.maxPlayers))
    : 0n
  const payoutLines = previewPool > 0n ? computePayoutPreview(previewPool, entrantCountForSplit) : []

  let primary: React.ReactNode = null
  if (paying) {
    primary = <PayingRow />
  } else if (open && !sng.myRegistered && !full) {
    primary = <Row tone="main" lead={<Tile icon={canPay ? 'spade' : 'lock'} />} title={canPay ? 'Join' : 'Not open yet'} disabled={busy || !canPay} onClick={join} />
  } else if (open && sng.myRegistered) {
    primary = <Row tone="danger" lead={<Tile icon="close" color="coral" />} title="Leave" disabled={busy} onClick={leave} />
  }

  const coin = (uatom: string) => BigInt(uatom) === 0n ? 'Free' : `${formatAtom(uatom)} ${getCoinDenom()}`

  return (
    <fieldset className="lg-page lg-lock" disabled={paying}>
      <BackHeader title={title(sng)} onBack={back} />
      <div className="lg-scroll">
        <Hero />
        <div className="lg-col">
          <main className="lg-panel">
            {!sng && loadError && (
              <Row lead={<Tile icon="refresh" color="coral" />} title={<span role="status">Couldn't load</span>} end="Retry" onClick={() => void fetchSng()} />
            )}
            {!sng && !loadError && <p role="status" className="lg-status">Loading…</p>}
            {sng && (
              <>
                <span className="lg-seats lg-seats--big" role="img" aria-label={`${sng.registeredCount} of ${sng.maxPlayers} seats taken`}>
                  {Array.from({ length: sng.maxPlayers }, (_, i) => <i key={i} data-taken={i < sng.registeredCount || undefined} />)}
                </span>
                <dl className="lg-details">
                  <div><dt>Buy-in</dt><dd>{coin(sng.buyIn)}</dd></div>
                  {feeUatom > 0n && <div><dt>Fee</dt><dd>{coin(sng.fee)}</dd></div>}
                  {previewPool > 0n && <div><dt>Prize pool</dt><dd>{coin(String(previewPool))}</dd></div>}
                  {payoutLines.map((line) => (
                    <div key={line.place}>
                      <dt>{ordinal(line.place)} place · {line.pct}%</dt>
                      <dd>{coin(line.amountUatom)}</dd>
                    </div>
                  ))}
                  {myPrize && <div><dt>Your payout</dt><dd>{coin(myPrize)}</dd></div>}
                  {sng.status === 'needs_review' && <div><dt>Game ID</dt><dd>{sng.id.slice(0, 12)}</dd></div>}
                </dl>
              </>
            )}
            {sng?.status === 'starting' && <p role="status" className="lg-status">Shuffling…</p>}
            {primary}
          </main>
        </div>
      </div>
    </fieldset>
  )
}
