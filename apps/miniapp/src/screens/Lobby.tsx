import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import { Atom, Button, Field, Segmented, card, inputStyle } from '../components/ui/kit.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'

type Tab = 'games' | 'tournaments' | 'create'
const TABS: { value: Tab; label: string }[] = [
  { value: 'games', label: 'Games' },
  { value: 'tournaments', label: 'Tournaments' },
  { value: 'create', label: 'Create' },
]
const SEATS = [4, 5, 6].map((n) => ({ value: n, label: String(n) }))
const isZero = (atom: string) => /^0(?:\.0{1,6})?$/.test(atom.trim())

function localDateTime(minutesFromNow: number) {
  const date = new Date(Date.now() + minutesFromNow * 60_000)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Register / open / unaffordable, shared by both kinds of card. */
function EntryButton({ sng, balance, loading, onRegister, onOpen }: {
  sng: SngInfo; balance: string; loading: boolean; onRegister: (id: string) => void; onOpen: (id: string) => void
}) {
  if (sng.myRegistered) return <Button variant="secondary" onClick={() => onOpen(sng.id)} style={{ color: T.textPurple }}>Registered ›</Button>
  if (sng.status !== 'open' || sng.registeredCount >= sng.maxPlayers) return null
  const hasFunds = BigInt(balance) >= BigInt(sng.buyIn) + BigInt(sng.fee)
  return <Button disabled={loading || !hasFunds} onClick={() => onRegister(sng.id)}>{hasFunds ? 'Register' : 'Insufficient funds'}</Button>
}

function Seats({ filled, max }: { filled: number; max: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ display: 'flex', gap: 3 }}>
        {Array.from({ length: max }, (_, i) => (
          <div key={i} style={{ width: 8, height: 8, borderRadius: '50%', background: i < filled ? T.purple : 'rgba(255,255,255,0.15)' }} />
        ))}
      </div>
      <span style={{ fontFamily: T.mono, fontSize: 13, color: T.textSecondary }}>{filled}/{max}</span>
    </div>
  )
}

function Price({ sng }: { sng: SngInfo }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
      <Atom uatom={sng.buyIn} size={18} />
      {BigInt(sng.fee) > 0n && <span style={{ fontFamily: T.mono, fontSize: 12, color: T.textDim }}>+{formatAtom(sng.fee)}</span>}
    </div>
  )
}

function TableCard({ sng, onCancel, isAdmin, ...entry }: Parameters<typeof EntryButton>[0] & { onCancel: (id: string) => void; isAdmin: boolean }) {
  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Price sng={sng} />
        <Seats filled={sng.registeredCount} max={sng.maxPlayers} />
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        {isAdmin && sng.status === 'open' && (
          <Button variant="danger" disabled={entry.loading} onClick={() => onCancel(sng.id)} style={{ flex: '0 0 44px', padding: 0 }}>✕</Button>
        )}
        {sng.status === 'starting'
          ? <div style={{ flex: 1, minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: T.syne, fontWeight: 800, color: T.textAmber }}>Starting…</div>
          : <EntryButton sng={sng} {...entry} />}
      </div>
    </div>
  )
}

function TournamentCard({ sng, ...entry }: Parameters<typeof EntryButton>[0]) {
  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Price sng={sng} />
        <span style={{ fontFamily: T.mono, fontSize: 13, color: T.textSecondary }}>{sng.registeredCount}/{sng.maxPlayers}</span>
      </div>
      {sng.scheduledStartAt && (
        <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: sng.status === 'checkin' ? T.textAmber : T.textMuted }}>
          {sng.status === 'checkin' ? 'Check-in open' : when(sng.scheduledStartAt)}
        </div>
      )}
      <EntryButton sng={sng} {...entry} />
    </div>
  )
}

function Empty({ children }: { children: string }) {
  return <div style={{ color: T.textDim, fontFamily: T.syne, fontSize: 14, textAlign: 'center', paddingTop: 48 }}>{children}</div>
}

function CreateTable({ loading, onCreate }: { loading: boolean; onCreate: (buyInAtom: string, addBots: boolean, maxPlayers: number) => void }) {
  const [buyIn, setBuyIn] = useState('0')
  const [bots, setBots] = useState(false)
  const [players, setPlayers] = useState(6)
  const free = isZero(buyIn)
  return (
    <>
      <Field label="Buy-in">
        <input aria-label="Buy-in in ATOM" inputMode="decimal" value={buyIn} onChange={(e) => setBuyIn(e.target.value)} style={inputStyle} />
      </Field>
      <Field label="Players"><Segmented options={SEATS} value={players} onChange={setPlayers} /></Field>
      {free && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textSecondary }}>
          <input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} style={{ width: 18, height: 18, accentColor: T.purple }} />
          Add bots
        </label>
      )}
      <Button disabled={loading} onClick={() => onCreate(buyIn.trim(), free && bots, players)}>Create table</Button>
    </>
  )
}

function CreateTournament({ loading, onCreate }: { loading: boolean; onCreate: (input: Parameters<typeof api.createTournament>[1]) => void }) {
  const showToast = useStore((s) => s.showToast)
  const [buyIn, setBuyIn] = useState('1')
  const [players, setPlayers] = useState(24)
  const [closes, setCloses] = useState(() => localDateTime(30))
  const [checkInMinutes, setCheckInMinutes] = useState(5)
  const [perTable, setPerTable] = useState(6)

  const submit = () => {
    const open = new Date(closes)
    const close = new Date(open.getTime() + checkInMinutes * 60_000)
    if (Number.isNaN(open.getTime()) || open <= new Date()) return showToast('Registration must close in the future')
    if (!Number.isInteger(checkInMinutes) || checkInMinutes < 1 || checkInMinutes > 60) return showToast('Check-in must be 1–60 minutes')
    if (!Number.isInteger(players) || players < 2 || players > 60) return showToast('Players must be 2–60')
    // Players are seated only after check-in closes. One elimination round per
    // table level, sized from the maximum field; actual tables follow check-ins.
    const phases: { maxPlayersPerTable: number; advanceCount: number; breakAfterMs: number }[] = []
    for (let remaining = players; remaining > perTable; remaining = Math.ceil(remaining / perTable)) {
      phases.push({ maxPlayersPerTable: perTable, advanceCount: 1, breakAfterMs: 0 })
    }
    phases.push({ maxPlayersPerTable: perTable, advanceCount: 0, breakAfterMs: 0 })
    onCreate({
      buyInAtom: buyIn.trim(), maxPlayers: players,
      registrationClosesAt: open.toISOString(), checkinOpensAt: open.toISOString(), checkinClosesAt: close.toISOString(), scheduledStartAt: close.toISOString(),
      phases,
    })
  }

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <Field label="Buy-in"><input inputMode="decimal" value={buyIn} onChange={(e) => setBuyIn(e.target.value)} style={inputStyle} /></Field>
        <Field label="Players"><input type="number" min={2} max={60} value={players} onChange={(e) => setPlayers(Number(e.target.value))} style={inputStyle} /></Field>
      </div>
      <Field label="Registration closes">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
          <input aria-label="Date" type="date" value={closes.slice(0, 10)} onChange={(e) => setCloses(e.target.value + 'T' + closes.slice(11, 16))} style={inputStyle} />
          <input aria-label="Time" type="time" value={closes.slice(11, 16)} onChange={(e) => setCloses(closes.slice(0, 10) + 'T' + e.target.value)} style={{ ...inputStyle, width: 'auto' }} />
        </div>
      </Field>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <Field label="Check-in (min)"><input type="number" min={1} max={60} value={checkInMinutes} onChange={(e) => setCheckInMinutes(Number(e.target.value))} style={inputStyle} /></Field>
        <Field label="Per table"><Segmented options={SEATS} value={perTable} onChange={setPerTable} /></Field>
      </div>
      <Button disabled={loading} onClick={submit}>{loading ? 'Creating…' : 'Create tournament'}</Button>
    </>
  )
}

export function Lobby() {
  const token = useStore((s) => s.token)!
  const me = useStore((s) => s.me)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const tab = useStore((s) => s.lobbyTab)
  const setTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)

  const [sngs, setSngs] = useState<SngInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [createKind, setCreateKind] = useState<'sng' | 'tournament'>('sng')
  const requestVersionRef = useRef(0)

  // Poll the list and the player together: /api/me carries the balance and
  // activeGameId, which App uses to seat the player when their table starts.
  const refresh = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    api.me(token).then((m) => { if (requestVersion === requestVersionRef.current) setMe(m) }).catch(() => {})
    try {
      const data = await api.sngs(token)
      if (requestVersion === requestVersionRef.current) setSngs(data)
    } catch {
      // next poll retries
    }
  }, [token, setMe])

  useEffect(() => {
    void refresh()
    const id = setInterval(refresh, 3000)
    return () => {
      clearInterval(id)
      requestVersionRef.current += 1
    }
  }, [refresh])

  const run = async (fn: () => Promise<void>, fallback: string) => {
    setLoading(true)
    try {
      await fn()
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : fallback)
    } finally {
      setLoading(false)
    }
  }

  const open = (sngId: string) => setScreen('waiting', { sngId })
  const register = (sngId: string) => run(async () => { await api.register(token, sngId); open(sngId) }, 'Registration failed')
  const cancel = (sngId: string) => run(async () => { await api.cancelSng(token, sngId); await refresh() }, 'Couldn’t cancel')
  const createTable = (buyInAtom: string, addBots: boolean, maxPlayers: number) =>
    run(async () => { open((await api.createSng(token, buyInAtom, addBots, maxPlayers)).id) }, 'Couldn’t create table')
  const createTournament = (input: Parameters<typeof api.createTournament>[1]) =>
    run(async () => {
      try {
        await api.createTournament(token, input)
      } catch (err) {
        const message = err instanceof Error ? err.message : ''
        throw new Error(message.includes('Every paid place must be available') ? 'Use at least 3 per table: the top 3 are paid'
          : message.includes('Buy-in') ? 'Invalid buy-in'
          : message.includes('balance') ? 'Insufficient funds'
          : message)
      }
      setTab('tournaments')
    }, 'Couldn’t create tournament')

  const balance = me?.availableBalanceUatom ?? me?.balanceUatom ?? '0'
  const entry = { balance, loading, onRegister: register, onOpen: open }
  const tables = sngs.filter((s) => s.tournamentType !== 'event')
  const tournaments = sngs.filter((s) => s.tournamentType === 'event')
    .sort((a, b) => Number(Boolean(b.myRegistered)) - Number(Boolean(a.myRegistered)))

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.base, overflow: 'hidden' }}>
      <div style={{ padding: '20px 20px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
        <div style={{ fontFamily: T.syne, fontSize: 22, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em' }}>ATOM POKER</div>
        {me && (
          <button aria-label="Wallet" onClick={() => setScreen('wallet')} style={{ display: 'flex', alignItems: 'center', gap: 7, background: T.bgAmber, border: `1px solid ${T.borderAmber}`, borderRadius: 24, padding: '8px 14px', cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>
            <AtomLogo size={15} style={{ color: T.textAmber }} />
            <span style={{ fontFamily: BigInt(balance) === 0n ? T.syne : T.mono, fontSize: 15, fontWeight: 700, color: T.textAmber }}>
              {BigInt(balance) === 0n ? 'Deposit' : formatAtom(balance)}
            </span>
          </button>
        )}
      </div>

      <div role="tablist" style={{ display: 'flex', borderBottom: `1px solid ${T.borderRow}`, flexShrink: 0 }}>
        {TABS.map(({ value, label }) => (
          <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)} style={{
            flex: 1, background: 'none', border: 'none', borderBottom: `2px solid ${tab === value ? T.purple : 'transparent'}`,
            color: tab === value ? T.textPrimary : T.textMuted, fontFamily: T.syne, fontSize: 13, fontWeight: 800,
            padding: '10px 0', cursor: 'pointer', WebkitTapHighlightColor: 'transparent',
          }}>{label}</button>
        ))}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {tab === 'games' && (tables.length === 0
          ? <Empty>No tables</Empty>
          : tables.map((sng) => <TableCard key={sng.id} sng={sng} onCancel={cancel} isAdmin={me?.isAdmin ?? false} {...entry} />))}

        {tab === 'tournaments' && (tournaments.length === 0
          ? <Empty>No tournaments</Empty>
          : tournaments.map((sng) => <TournamentCard key={sng.id} sng={sng} {...entry} />))}

        {tab === 'create' && <>
          <Segmented options={[{ value: 'sng', label: 'Sit & Go' }, { value: 'tournament', label: 'Tournament' }]} value={createKind} onChange={setCreateKind} />
          {createKind === 'sng'
            ? <CreateTable loading={loading} onCreate={createTable} />
            : <CreateTournament loading={loading} onCreate={createTournament} />}
        </>}
      </div>
    </div>
  )
}
