import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import { DepositButton } from '../components/ui/DepositButton.js'
import { Atom, Button, Field, Segmented, card, inputStyle } from '../components/ui/kit.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart } from '../lib/format.js'

const SEATS = [4, 5, 6].map((n) => ({ value: n, label: String(n) }))
const isZero = (atom: string) => /^0(?:\.0{1,6})?$/.test(atom.trim())

/** The next quarter hour at least 30 minutes away, as a datetime-local value. */
function defaultStart(): string {
  const date = new Date(Date.now() + 30 * 60_000)
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

function AtomInput({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) {
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        aria-label={ariaLabel}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...inputStyle, paddingRight: 64 }}
      />
      <span style={{
        position: 'absolute',
        right: 12,
        fontFamily: T.mono,
        fontSize: 12,
        fontWeight: 600,
        color: T.textAmber,
        pointerEvents: 'none',
      }}>
        ATOM
      </span>
    </div>
  )
}

/** Compact right-aligned action for single-row lobby tiles. */
function RowAction({ sng, balance, loading, onRegister, onOpen }: {
  sng: SngInfo; balance: string; loading: boolean; onRegister: (id: string) => void; onOpen: (id: string) => void
}) {
  if (sng.myRegistered) {
    return (
      <Button
        variant="secondary"
        onClick={() => onOpen(sng.id)}
        style={{ width: 'auto', minWidth: 108, color: T.textPurple, borderColor: T.borderStrong }}
      >
        Registered ›
      </Button>
    )
  }
  if (sng.status === 'starting') {
    return (
      <span style={{ fontFamily: T.sans, fontSize: 13, fontWeight: 700, color: T.textAmber, paddingRight: 4 }}>
        Starting…
      </span>
    )
  }
  if (sng.status !== 'open' || sng.registeredCount >= sng.maxPlayers) return null
  const hasFunds = BigInt(balance) >= BigInt(sng.buyIn) + BigInt(sng.fee)
  if (!hasFunds) {
    return (
      <span style={{
        fontFamily: T.sans,
        fontSize: 12,
        fontWeight: 600,
        color: T.textDim,
        padding: '0 10px',
        minHeight: 44,
        display: 'inline-flex',
        alignItems: 'center',
      }}>
        Low balance
      </span>
    )
  }
  return (
    <Button
      disabled={loading}
      onClick={() => onRegister(sng.id)}
      style={{ width: 'auto', minWidth: 96, padding: '0 18px' }}
    >
      Register
    </Button>
  )
}

function Price({ sng }: { sng: SngInfo }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
      <Atom uatom={sng.buyIn} size={17} />
      {BigInt(sng.fee) > 0n && (
        <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 11, color: T.textDim }}>
          +{formatAtom(sng.fee)}
        </span>
      )}
    </div>
  )
}

function SeatBadge({ filled, max }: { filled: number; max: number }) {
  return (
    <span style={{
      fontFamily: T.mono,
      fontVariantNumeric: 'tabular-nums',
      fontSize: 12,
      fontWeight: 500,
      color: T.textSecondary,
      background: T.rowBg,
      border: `1px solid ${T.borderRow}`,
      borderRadius: 8,
      padding: '2px 7px',
    }}>
      {filled}/{max}
    </span>
  )
}

function TableCard({ sng, onCancel, isAdmin, ...entry }: Parameters<typeof RowAction>[0] & { onCancel: (id: string) => void; isAdmin: boolean }) {
  const isFree = BigInt(sng.buyIn) === 0n
  return (
    <div style={{
      ...card,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '12px 12px 12px 14px',
      gap: 10,
      position: 'relative',
      overflow: 'hidden',
    }}>
      <div aria-hidden style={{
        position: 'absolute',
        left: 0,
        top: 10,
        bottom: 10,
        width: 3,
        borderRadius: '0 3px 3px 0',
        background: isFree ? T.textGreen : T.textAmber,
      }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <Price sng={sng} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SeatBadge filled={sng.registeredCount} max={sng.maxPlayers} />
          <span style={{ fontFamily: T.sans, fontSize: 12, color: T.textMuted }}>
            {sng.maxPlayers}-max Sit &amp; Go
          </span>
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {isAdmin && sng.status === 'open' && (
          <Button variant="danger" disabled={entry.loading} onClick={() => onCancel(sng.id)} style={{ width: 44, padding: 0 }}>
            ✕
          </Button>
        )}
        <RowAction sng={sng} {...entry} />
      </div>
    </div>
  )
}

function TournamentCard({ sng, ...entry }: Parameters<typeof RowAction>[0]) {
  const isFree = BigInt(sng.buyIn) === 0n
  return (
    <div style={{
      ...card,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '12px 12px 12px 14px',
      gap: 10,
      position: 'relative',
      overflow: 'hidden',
    }}>
      <div aria-hidden style={{
        position: 'absolute',
        left: 0,
        top: 10,
        bottom: 10,
        width: 3,
        borderRadius: '0 3px 3px 0',
        background: isFree ? T.textGreen : T.textAmber,
      }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <Price sng={sng} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SeatBadge filled={sng.registeredCount} max={sng.maxPlayers} />
          {sng.startsAt && (
            <span style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 600, color: sng.status === 'open' ? T.textMuted : T.textGreen }}>
              {sng.status === 'open' ? formatStart(sng.startsAt) : 'Live'}
            </span>
          )}
        </div>
      </div>
      <div style={{ flexShrink: 0 }}>
        <RowAction sng={sng} {...entry} />
      </div>
    </div>
  )
}

function Empty({ children }: { children: string }) {
  return <div style={{ color: T.textDim, fontFamily: T.sans, fontSize: 14, textAlign: 'center', paddingTop: 48 }}>{children}</div>
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        minHeight: 44,
        padding: '0 12px',
        borderRadius: 12,
        background: T.rowBg,
        border: `1px solid ${T.border}`,
        color: T.textSecondary,
        fontFamily: T.sans,
        fontSize: 14,
        fontWeight: 600,
        cursor: 'pointer',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      <span>{label}</span>
      <span style={{
        width: 42,
        height: 24,
        borderRadius: 999,
        padding: 2,
        background: checked ? T.purple : 'rgba(255,255,255,0.14)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        transition: 'background 0.15s ease',
      }}>
        <span style={{ width: 20, height: 20, borderRadius: '50%', background: T.textPrimary, boxShadow: '0 1px 4px rgba(0,0,0,0.4)' }} />
      </span>
    </button>
  )
}

function CreateTable({ loading, onCreate }: { loading: boolean; onCreate: (buyInAtom: string, addBots: boolean, maxPlayers: number) => void }) {
  const [buyIn, setBuyIn] = useState('0')
  const [bots, setBots] = useState(true)
  const [players, setPlayers] = useState(6)
  const free = isZero(buyIn)
  return (
    <div style={card}>
      <div className="create-fields">
        <Field label="Buy-in">
          <AtomInput ariaLabel="Buy-in in ATOM" value={buyIn} onChange={setBuyIn} />
        </Field>
        <Field label="Players">
          <Segmented options={SEATS} value={players} onChange={setPlayers} mono />
        </Field>
      </div>
      {free && <Toggle label="Add bots" checked={bots} onChange={setBots} />}
      <div className="menu-action">
        <Button disabled={loading} onClick={() => onCreate(buyIn.trim(), free && bots, players)}>Create table</Button>
      </div>
    </div>
  )
}

function CreateTournament({ loading, onCreate }: { loading: boolean; onCreate: (buyInAtom: string, startsAt: string) => void }) {
  const showToast = useStore((s) => s.showToast)
  const [buyIn, setBuyIn] = useState('1')
  const [startsAt, setStartsAt] = useState(defaultStart)

  const submit = () => {
    const start = new Date(startsAt)
    if (Number.isNaN(start.getTime()) || start <= new Date()) return showToast('Start must be in the future')
    onCreate(buyIn.trim(), start.toISOString())
  }

  return (
    <div style={card}>
      <div className="create-fields create-fields-tournament">
        <Field label="Buy-in">
          <AtomInput ariaLabel="Buy-in in ATOM" value={buyIn} onChange={setBuyIn} />
        </Field>
        <Field label="Starts">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
            <input aria-label="Date" type="date" value={startsAt.slice(0, 10)} onChange={(e) => setStartsAt(e.target.value + 'T' + startsAt.slice(11, 16))} style={inputStyle} />
            <input aria-label="Time" type="time" value={startsAt.slice(11, 16)} onChange={(e) => setStartsAt(startsAt.slice(0, 10) + 'T' + e.target.value)} style={{ ...inputStyle, width: 'auto' }} />
          </div>
        </Field>
      </div>
      <div className="menu-action">
        <Button disabled={loading} onClick={submit}>{loading ? 'Creating…' : 'Create tournament'}</Button>
      </div>
    </div>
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
  const createTournament = (buyInAtom: string, startsAt: string) =>
    run(async () => { open((await api.createTournament(token, buyInAtom, startsAt)).id) }, 'Couldn’t create tournament')

  const balance = me?.availableBalanceUatom ?? me?.balanceUatom ?? '0'
  const needsDeposit = BigInt(balance) === 0n
  const entry = { balance, loading, onRegister: register, onOpen: open }
  const tables = sngs.filter((s) => !s.startsAt)
  const tournaments = sngs.filter((s) => s.startsAt)
    .sort((a, b) => Number(Boolean(b.myRegistered)) - Number(Boolean(a.myRegistered)))

  const openCreate = () => {
    setCreateKind(tab === 'tournaments' ? 'tournament' : 'sng')
    setTab('create')
  }

  return (
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: `radial-gradient(ellipse at 50% -12%, rgba(22, 97, 77, 0.36) 0%, ${T.base} 52%)`,
      overflow: 'hidden',
    }}>
      {/* Top bar with safe-area padding & 44px brushed-gold wallet pill */}
      <div className="lobby-measure" style={{
        paddingTop: 'max(16px, env(safe-area-inset-top))',
        paddingInline: 'clamp(8px, calc(20vw - 56px), 16px)',
        paddingBottom: 12,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexShrink: 0,
      }}>
        <div style={{ fontFamily: T.syne, fontSize: 22, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em' }}>
          ATOM POKER
        </div>
        {me && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {needsDeposit ? (
              <DepositButton compact onClick={() => setScreen('wallet')}>Balance</DepositButton>
            ) : (
              <button
                className="tactile-btn"
                aria-label="Wallet"
                onClick={() => setScreen('wallet')}
                style={{
                  minHeight: 44,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  background: T.bgAmber,
                  border: `1px solid ${T.borderBrass}`,
                  boxShadow: `inset 0 1px 0 ${T.highlightEdge}`,
                  borderRadius: 999,
                  padding: '0 14px',
                  cursor: 'pointer',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                <AtomLogo size={15} style={{ color: T.textAmber }} />
                <span style={{
                  fontFamily: T.mono,
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 14,
                  fontWeight: 700,
                  color: T.textAmberBright,
                }}>
                  {formatAtom(balance)}
                </span>
              </button>
            )}
            <button
              className="tactile-btn"
              aria-label="Settings"
              onClick={() => setScreen('settings')}
              style={{
                minHeight: 44,
                minWidth: 44,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: T.bgMuted,
                border: `1px solid ${T.border}`,
                borderRadius: 12,
                cursor: 'pointer',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {/* Gear icon — inline SVG, no dep needed */}
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: T.textMuted }}>
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* Flattened navigation: Games | Tournaments + right-aligned + New */}
      <div className="lobby-measure" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        padding: '0 16px 10px',
        borderBottom: `1px solid ${T.borderRow}`,
        flexShrink: 0,
      }}>
        <div role="tablist" style={{ display: 'flex', gap: 6 }}>
          {([
            { value: 'games', label: 'Games' },
            { value: 'tournaments', label: 'Tournaments' },
          ] as const).map(({ value, label }) => {
            const on = tab === value
            return (
              <button
                key={value}
                role="tab"
                aria-selected={on}
                onClick={() => setTab(value)}
                style={{
                  minHeight: 40,
                  padding: '0 14px',
                  borderRadius: 10,
                  border: on ? `1px solid ${T.borderStrong}` : '1px solid transparent',
                  background: on ? T.bgPurple : 'transparent',
                  color: on ? T.textPrimary : T.textMuted,
                  fontFamily: T.sans,
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                {label}
              </button>
            )
          })}
        </div>

        <button
          className="tactile-btn"
          role="tab"
          aria-selected={tab === 'create'}
          onClick={() => (tab === 'create' ? setTab(createKind === 'tournament' ? 'tournaments' : 'games') : openCreate())}
          style={{
            minHeight: 40,
            padding: '0 14px',
            borderRadius: 10,
            border: `1px solid ${tab === 'create' ? T.borderStrong : T.border}`,
            background: tab === 'create' ? T.bgPurple : T.rowBg,
            color: tab === 'create' ? T.textPrimary : T.textSecondary,
            fontFamily: T.sans,
            fontSize: 13,
            fontWeight: 700,
            cursor: 'pointer',
            WebkitTapHighlightColor: 'transparent',
          }}
        >
          {tab === 'create' ? 'Close' : '+ New'}
        </button>
      </div>

      {/* Main list / create panel */}
      <div className="lobby-measure" style={{
        flex: 1,
        overflowY: 'auto',
        padding: '14px 16px',
        paddingBottom: 'max(24px, calc(env(safe-area-inset-bottom) + 16px))',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}>
        {tab === 'games' && (tables.length === 0
          ? <Empty>No open tables</Empty>
          : <div className="lobby-games">
            {tables.map((sng) => <TableCard key={sng.id} sng={sng} onCancel={cancel} isAdmin={me?.isAdmin ?? false} {...entry} />)}
          </div>)}

        {tab === 'tournaments' && (tournaments.length === 0
          ? <Empty>No upcoming tournaments</Empty>
          : <div className="lobby-games">
            {tournaments.map((sng) => <TournamentCard key={sng.id} sng={sng} {...entry} />)}
          </div>)}

        {tab === 'create' && (
          <div className="lobby-create" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Segmented
              options={[{ value: 'sng', label: 'Sit & Go' }, { value: 'tournament', label: 'Tournament' }]}
              value={createKind}
              onChange={setCreateKind}
            />
            {createKind === 'sng'
              ? <CreateTable loading={loading} onCreate={createTable} />
              : <CreateTournament loading={loading} onCreate={createTournament} />}
          </div>
        )}
      </div>
    </div>
  )
}
