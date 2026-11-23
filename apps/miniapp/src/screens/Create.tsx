import { useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { Button, Field, Screen, Segmented, inputStyle } from '../components/ui/kit.js'
import type { LobbyTab } from '../types.js'
import { T } from '../lib/tokens.js'

const KINDS: { value: LobbyTab; label: string }[] = [
  { value: 'tables', label: 'Table' },
  { value: 'tournaments', label: 'Tournament' },
]
const SEATS = [2, 3, 4, 5, 6].map((n) => ({ value: n, label: String(n) }))
const isZero = (atom: string) => /^0*(?:\.0*)?$/.test(atom.trim())

/** The next quarter hour at least 30 minutes away, as a datetime-local value. */
function defaultStart(): string {
  const date = new Date(Date.now() + 30 * 60_000)
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

/** A new table or tournament. Opens on the kind of the lobby tab it came from. */
export function Create() {
  const token = useStore((s) => s.token)!
  const tab = useStore((s) => s.lobbyTab)
  const setLobbyTab = useStore((s) => s.setLobbyTab)
  const setScreen = useStore((s) => s.setScreen)
  const showToast = useStore((s) => s.showToast)

  const [kind, setKind] = useState<LobbyTab>(tab)
  const [buyIn, setBuyIn] = useState('0')
  const [players, setPlayers] = useState(6)
  const [bots, setBots] = useState(false)
  const [startsAt, setStartsAt] = useState(defaultStart)
  const [busy, setBusy] = useState(false)
  const free = isZero(buyIn)

  const submit = async () => {
    const amount = buyIn.trim() || '0'
    let start: Date | null = null
    if (kind === 'tournaments') {
      start = new Date(startsAt)
      if (Number.isNaN(start.getTime()) || start <= new Date()) return showToast('Pick a time in the future')
    }
    setBusy(true)
    try {
      const sng = start
        ? await api.createTournament(token, amount, start.toISOString())
        : await api.createSng(token, amount, free && bots, players)
      setLobbyTab(kind)
      setScreen('waiting', { sngId: sng.id })
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : 'Couldn’t create')
      setBusy(false)
    }
  }

  return (
    <Screen title="New" onBack={() => setScreen('lobby')}>
      <Segmented options={KINDS} value={kind} onChange={setKind} />
      <Field label="Buy-in">
        <input aria-label="Buy-in in ATOM" inputMode="decimal" value={buyIn} onChange={(e) => setBuyIn(e.target.value)} onFocus={(e) => e.target.select()} style={inputStyle} />
      </Field>
      {kind === 'tables' ? <>
        <Field label="Players"><Segmented options={SEATS} value={players} onChange={setPlayers} /></Field>
        {free && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 32, fontFamily: T.ui, fontSize: 14, fontWeight: 700, color: T.textSecondary }}>
            <input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} style={{ width: 18, height: 18, accentColor: T.purple }} />
            Fill with bots
          </label>
        )}
      </> : (
        <Field label="Starts">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
            <input aria-label="Date" type="date" value={startsAt.slice(0, 10)} onChange={(e) => setStartsAt(e.target.value + 'T' + startsAt.slice(11, 16))} style={inputStyle} />
            <input aria-label="Time" type="time" value={startsAt.slice(11, 16)} onChange={(e) => setStartsAt(startsAt.slice(0, 10) + 'T' + e.target.value)} style={{ ...inputStyle, width: 'auto' }} />
          </div>
        </Field>
      )}
      <Button disabled={busy} onClick={submit}>{busy ? 'Creating…' : 'Create'}</Button>
    </Screen>
  )
}
