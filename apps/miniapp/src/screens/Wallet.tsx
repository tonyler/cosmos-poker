import { useState, useEffect, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { Screen } from '../components/ui/kit.js'
import type { GameHistoryItem } from '../types.js'
import { T } from '../lib/tokens.js'

// ponytail: kept for backwards compat — still referenced by existing tests
export function atomToUatom(atomStr: string): bigint | null {
  const parts = atomStr.trim().split('.')
  if (parts.length > 2 || !parts[0] || !/^\d+$/.test(parts[0])) return null
  if (parts[1] !== undefined && !/^\d+$/.test(parts[1])) return null
  const whole = BigInt(parts[0])
  const fracStr = (parts[1] ?? '').slice(0, 6).padEnd(6, '0')
  return whole * 1_000_000n + BigInt(fracStr)
}

function day(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function Line({ left, sub, right, color }: { left: string; sub: string; right: string; color: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: `1px solid ${T.borderRow}` }}>
      <div>
        <div style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 600, color: T.textPrimary }}>{left}</div>
        <div style={{ fontFamily: T.sans, fontSize: 12, color: T.textDim, marginTop: 2 }}>{sub}</div>
      </div>
      <div style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 14, fontWeight: 500, color }}>{right}</div>
    </div>
  )
}

function gameLine(g: GameHistoryItem) {
  const cost = BigInt(g.buyInUatom) + BigInt(g.feeUatom)
  const payout = BigInt(g.payoutUatom ?? '0')
  const date = day(g.finishedAt ?? g.registeredAt)
  const net = g.status === 'finished' ? payout - cost : g.status === 'cancelled' ? 0n : -cost
  const left = g.status === 'finished'
    ? (g.finishPlace === 1 ? 'Won' : g.finishPlace ? ordinal(g.finishPlace) : 'Finished')
    : g.status === 'cancelled' ? 'Cancelled' : 'Playing'
  if (cost === 0n) return { left, sub: date, right: 'Free', color: T.textDim }
  const sign = net > 0n ? '+' : net < 0n ? '−' : ''
  return { left, sub: date, right: `${sign}${formatAtom(String(net < 0n ? -net : net))}`, color: net > 0n ? T.textGreen : net < 0n ? T.textRed : T.textDim }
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
    <Screen onBack={() => setScreen('lobby')} title="History">
      {loadError && (
        <div role="alert" style={{ color: T.textMuted, fontFamily: T.sans, fontSize: 14, textAlign: 'center', paddingTop: 32 }}>
          Couldn't load history. It will retry automatically.
        </div>
      )}
      {!loadError && games.length === 0 && (
        <div style={{ color: T.textDim, fontFamily: T.sans, fontSize: 14, textAlign: 'center', paddingTop: 32 }}>
          No games yet
        </div>
      )}
      {games.map((g) => {
        const { left, sub, right, color } = gameLine(g)
        return <Line key={g.id} left={left} sub={sub} right={right} color={color} />
      })}
    </Screen>
  )
}
