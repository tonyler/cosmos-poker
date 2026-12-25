import { useCallback, useEffect, useRef, useState } from 'react'
import { api, fundTicket, type PendingWalletTicket } from '../../lib/api.js'
import { formatAtom } from '../../lib/atoms.js'
import { getCoinDenom } from '../../lib/network.js'
import { useStore } from '../../store/index.js'
import { PayingRow, Row, Tile } from '../../lounge/ui.js'

/** A paid entry still waiting for its payment: finish it or drop it instead of waiting it out. */
export function PendingEntry() {
  const token = useStore((s) => s.token)
  const paying = useStore((s) => s.paying)
  const setScreen = useStore((s) => s.setScreen)
  const setChessMatch = useStore((s) => s.setChessMatch)
  const showToast = useStore((s) => s.showToast)
  const [ticket, setTicket] = useState<PendingWalletTicket | null>(null)
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null)
  const version = useRef(0)

  const load = useCallback(async () => {
    const mine = ++version.current
    try {
      const next = token ? await api.pendingWalletTicket(token) : null
      if (mine === version.current) setTicket(next ?? null)
    } catch { /* offline: keep what is shown */ }
  }, [token])

  useEffect(() => {
    void load()
    const id = setInterval(load, 4000)
    return () => { clearInterval(id); version.current += 1 }
  }, [load])

  // Another row is paying: that row already says so.
  if (!token || !ticket || (paying && !busy)) return null
  if (busy === 'confirm') return <PayingRow />

  const act = async (kind: 'confirm' | 'cancel', fn: () => Promise<unknown>, fallback: string) => {
    if (useStore.getState().paying) return
    setBusy(kind)
    useStore.setState({ paying: true })
    try {
      await fn()
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : fallback)
    } finally {
      useStore.setState({ paying: false })
      await load()
      setBusy(null)
    }
  }

  const confirm = () => void act('confirm', async () => {
    await fundTicket(token, ticket.gameId, ticket, BigInt(ticket.amountUatom))
    if (ticket.gameType === 'chess') {
      setChessMatch(ticket.gameId)
      setScreen('chess-waiting')
    } else {
      setScreen('waiting', { sngId: ticket.gameId })
    }
  }, "Couldn't confirm")

  const cancel = () => void act('cancel', () => api.cancelWalletTicket(token, ticket.memo), "Couldn't cancel")

  return (
    <>
      <Row
        tone="wait" lead={<Tile icon="wallet" color="sun" />} title="Confirm in Keplr"
        end={<span className="lg-price">{formatAtom(ticket.amountUatom)} <small>{getCoinDenom()}</small></span>}
        disabled={busy !== null} onClick={confirm}
      />
      <Row tone="danger" lead={<Tile icon="close" color="coral" />} title="Cancel entry" disabled={busy !== null} onClick={cancel} />
    </>
  )
}
