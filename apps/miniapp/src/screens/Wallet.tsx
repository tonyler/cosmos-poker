import { useState, useEffect, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { BackHeader } from '../lounge/ui.js'
import type { GameHistoryItem } from '../types.js'

function day(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function gameLine(g: GameHistoryItem) {
  const cost = BigInt(g.buyInUatom) + BigInt(g.feeUatom)
  const payout = BigInt(g.payoutUatom ?? '0')
  const date = day(g.finishedAt ?? g.registeredAt)
  const net = g.status === 'finished' ? payout - cost : g.status === 'cancelled' ? 0n : -cost
  const left = g.status === 'finished'
    ? (g.finishPlace === 1 ? 'Won' : g.finishPlace ? ordinal(g.finishPlace) : 'Finished')
    : g.status === 'cancelled' ? 'Cancelled' : 'Playing'
  if (cost === 0n) return { left, date, right: 'Free', tone: 'muted' }
  const sign = net > 0n ? '+' : net < 0n ? '−' : ''
  return { left, date, right: `${sign}${formatAtom(String(net < 0n ? -net : net))}`, tone: net > 0n ? 'mint' : net < 0n ? 'coral' : 'muted' }
}

export function Wallet() {
  const token = useStore((s) => s.token)!
  const setScreen = useStore((s) => s.setScreen)
  const [games, setGames] = useState<GameHistoryItem[]>([])
  const [loadError, setLoadError] = useState(false)
  const loaded = useRef(false)

  useEffect(() => {
    const load = async () => {
      try {
        const data = await api.gameHistory(token)
        setGames(data)
        loaded.current = true
        setLoadError(false)
      } catch {
        if (!loaded.current) setLoadError(true)
      }
    }
    void load()
    const id = setInterval(load, 10_000)
    return () => clearInterval(id)
  }, [token])

  return (
    <div className="lg lg-page" data-screen="history">
      <BackHeader title="History" onBack={() => setScreen('lobby')} />
      <div className="lg-body">
        <div className="lg-col">
          {loadError && <p role="alert" className="lg-error">Couldn't load history. Retrying…</p>}
          {!loadError && games.length === 0 && <p className="lg-status">No games yet</p>}
          {games.length > 0 && (
            <ul className="lg-lines">
              {games.map((g) => {
                const { left, date, right, tone } = gameLine(g)
                return (
                  <li key={g.id}>
                    <span className="lg-name">{left}</span>
                    <span className="lg-chip">{date}</span>
                    <span className="lg-amount" data-tone={tone}>{right}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
