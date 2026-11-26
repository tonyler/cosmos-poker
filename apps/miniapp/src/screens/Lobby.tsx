import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import { Atom, Button, Field, Segmented, card, inputStyle } from '../components/ui/kit.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart } from '../lib/format.js'

const SEATS = [4, 5, 6].map((n) => ({ value: n, label: String(n) }))
const isZero = (atom: string) => /^0(?:\.0{1,6})?$/.test(atom.trim())

function useMediaQuery(query: string): boolean {
  const getMatch = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false

  const [matches, setMatches] = useState(getMatch)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(query)
    setMatches(mql.matches)
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])

  return matches
}

/** Exact prize pool preview matching WaitingRoom logic. */
function prizePoolUatom(sng: SngInfo): bigint {
  const buyIn = BigInt(sng.buyIn)
  if (buyIn <= 0n) return 0n
  const recorded = sng.prize_pool_uatom ? BigInt(sng.prize_pool_uatom) : 0n
  if (recorded > 0n) return recorded
  const count = sng.startsAt ? Math.max(1, sng.registeredCount) : sng.maxPlayers
  return buyIn * BigInt(count)
}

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
        style={{ width: 'auto', minWidth: 112, color: T.textPurple, borderColor: T.borderStrong }}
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
      style={{ width: 'auto', minWidth: 100, padding: '0 18px' }}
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

function SeatMeter({ filled, max }: { filled: number; max: number }) {
  const pct = Math.min(100, Math.round((filled / Math.max(1, max)) * 100))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 74 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
        <span style={{ fontFamily: T.sans, fontSize: 10, fontWeight: 700, color: T.textDim, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
          Seats
        </span>
        <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 13, fontWeight: 600, color: T.textPrimary }}>
          {filled}/{max}
        </span>
      </div>
      <div style={{ height: 4, borderRadius: 99, overflow: 'hidden', background: T.rowBg }}>
        <div style={{
          height: '100%',
          width: `${pct}%`,
          borderRadius: 99,
          background: pct >= 75 ? T.amber : T.purple,
        }} />
      </div>
    </div>
  )
}

function LobbyRowCard({
  sng,
  subtitle,
  subtitleColor = T.textMuted,
  isWideRow,
  extraAction,
  ...entry
}: Parameters<typeof RowAction>[0] & {
  subtitle: string
  subtitleColor?: string
  isWideRow: boolean
  extraAction?: React.ReactNode
}) {
  const isFree = BigInt(sng.buyIn) === 0n
  const pool = prizePoolUatom(sng)
  const poolLabel = sng.startsAt && sng.status === 'open' ? 'Pool' : 'Prize pool'

  const openDetails = () => entry.onOpen(sng.id)

  return (
    <div
      className="lobby-row-card"
      style={{
        ...card,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: isWideRow ? '14px 16px 14px 18px' : '12px 12px 12px 14px',
        gap: isWideRow ? 16 : 10,
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div aria-hidden style={{
        position: 'absolute',
        left: 0,
        top: 10,
        bottom: 10,
        width: 3,
        borderRadius: '0 3px 3px 0',
        background: isFree ? T.textGreen : T.textAmber,
      }} />

      {/* Clickable info region opens WaitingRoom to inspect full payout splits */}
      <div
        role="button"
        tabIndex={0}
        onClick={openDetails}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetails() } }}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: isWideRow ? 16 : 8,
          cursor: 'pointer',
          borderRadius: 8,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, flex: '1 1 auto' }}>
          <Price sng={sng} />
          {isWideRow ? (
            <span style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 500, color: subtitleColor, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {subtitle}
            </span>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <SeatBadge filled={sng.registeredCount} max={sng.maxPlayers} />
              <span style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 500, color: subtitleColor }}>
                {subtitle}
              </span>
              {pool > 0n && (
                <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 11, fontWeight: 500, color: T.textAmber }}>
                  · {formatAtom(String(pool))} pool
                </span>
              )}
            </div>
          )}
        </div>

        {isWideRow && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 22, flexShrink: 0 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 104 }}>
              <span style={{ fontFamily: T.sans, fontSize: 10, fontWeight: 700, color: T.textDim, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                {pool > 0n ? poolLabel : 'Format'}
              </span>
              {pool > 0n ? (
                <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 13, fontWeight: 600, color: T.textAmberBright }}>
                  {formatAtom(String(pool))} ATOM
                </span>
              ) : (
                <span style={{ fontFamily: T.sans, fontSize: 13, fontWeight: 600, color: T.textSecondary }}>
                  Free play
                </span>
              )}
            </div>

            <SeatMeter filled={sng.registeredCount} max={sng.maxPlayers} />
          </div>
        )}
      </div>

      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 6,
        flexShrink: 0,
        minWidth: isWideRow ? 116 : undefined,
      }}>
        {extraAction}
        <RowAction sng={sng} {...entry} />
      </div>
    </div>
  )
}

function TableCard({ sng, onCancel, isAdmin, isWideRow, ...entry }: Parameters<typeof RowAction>[0] & {
  onCancel: (id: string) => void
  isAdmin: boolean
  isWideRow: boolean
}) {
  return (
    <LobbyRowCard
      sng={sng}
      subtitle={isWideRow ? `${sng.maxPlayers}-max Sit & Go` : `${sng.maxPlayers}-max`}
      isWideRow={isWideRow}
      extraAction={isAdmin && sng.status === 'open' ? (
        <Button variant="danger" disabled={entry.loading} onClick={() => onCancel(sng.id)} style={{ width: 44, padding: 0 }}>
          ✕
        </Button>
      ) : undefined}
      {...entry}
    />
  )
}

function TournamentCard({ sng, isWideRow, ...entry }: Parameters<typeof RowAction>[0] & { isWideRow: boolean }) {
  const startLabel = sng.startsAt ? (sng.status === 'open' ? formatStart(sng.startsAt) : 'Live') : 'Tournament'
  return (
    <LobbyRowCard
      sng={sng}
      subtitle={startLabel}
      subtitleColor={sng.status === 'open' ? T.textMuted : T.textGreen}
      isWideRow={isWideRow}
      {...entry}
    />
  )
}

function Empty({ children }: { children: string }) {
  return (
    <div style={{
      ...card,
      alignItems: 'center',
      justifyContent: 'center',
      padding: '44px 20px',
      background: T.cardBgMuted,
      boxShadow: 'none',
      color: T.textDim,
      fontFamily: T.sans,
      fontSize: 14,
      textAlign: 'center',
    }}>
      {children}
    </div>
  )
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

function CreateTable({ loading, onCreate, embedded = false }: {
  loading: boolean
  onCreate: (buyInAtom: string, addBots: boolean, maxPlayers: number) => void
  embedded?: boolean
}) {
  const [buyIn, setBuyIn] = useState('0')
  const [bots, setBots] = useState(true)
  const [players, setPlayers] = useState(6)
  const free = isZero(buyIn)
  return (
    <div style={embedded ? { display: 'flex', flexDirection: 'column', gap: 14 } : card}>
      <Field label="Buy-in">
        <AtomInput ariaLabel="Buy-in in ATOM" value={buyIn} onChange={setBuyIn} />
      </Field>
      <Field label="Players">
        <Segmented options={SEATS} value={players} onChange={setPlayers} mono />
      </Field>
      {free && <Toggle label="Add bots" checked={bots} onChange={setBots} />}
      <Button disabled={loading} onClick={() => onCreate(buyIn.trim(), free && bots, players)}>Create table</Button>
    </div>
  )
}

function CreateTournament({ loading, onCreate, embedded = false }: {
  loading: boolean
  onCreate: (buyInAtom: string, startsAt: string) => void
  embedded?: boolean
}) {
  const showToast = useStore((s) => s.showToast)
  const [buyIn, setBuyIn] = useState('1')
  const [startsAt, setStartsAt] = useState(defaultStart)

  const submit = () => {
    const start = new Date(startsAt)
    if (Number.isNaN(start.getTime()) || start <= new Date()) return showToast('Start must be in the future')
    onCreate(buyIn.trim(), start.toISOString())
  }

  return (
    <div style={embedded ? { display: 'flex', flexDirection: 'column', gap: 14 } : card}>
      <Field label="Buy-in">
        <AtomInput ariaLabel="Buy-in in ATOM" value={buyIn} onChange={setBuyIn} />
      </Field>
      <Field label="Starts">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
          <input aria-label="Date" type="date" value={startsAt.slice(0, 10)} onChange={(e) => setStartsAt(e.target.value + 'T' + startsAt.slice(11, 16))} style={inputStyle} />
          <input aria-label="Time" type="time" value={startsAt.slice(11, 16)} onChange={(e) => setStartsAt(startsAt.slice(0, 10) + 'T' + e.target.value)} style={{ ...inputStyle, width: 'auto' }} />
        </div>
      </Field>
      <Button disabled={loading} onClick={submit}>{loading ? 'Creating…' : 'Create tournament'}</Button>
    </div>
  )
}

function NavTabs({ tab, setTab, tablesCount, tournamentsCount }: {
  tab: 'games' | 'tournaments' | 'create'
  setTab: (t: 'games' | 'tournaments' | 'create') => void
  tablesCount: number
  tournamentsCount: number
}) {
  return (
    <div role="tablist" style={{ display: 'flex', gap: 6 }}>
      {([
        { value: 'games', label: 'Games', count: tablesCount },
        { value: 'tournaments', label: 'Tournaments', count: tournamentsCount },
      ] as const).map(({ value, label, count }) => {
        const on = tab === value
        return (
          <button
            key={value}
            className="menu-tab"
            role="tab"
            aria-selected={on}
            onClick={() => setTab(value)}
            style={{
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 10,
              border: on ? `1px solid ${T.borderStrong}` : '1px solid transparent',
              background: on ? T.bgPurple : 'transparent',
              color: on ? T.textPrimary : T.textMuted,
              fontFamily: T.sans,
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            <span>{label}</span>
            {count > 0 && (
              <span
                aria-hidden
                style={{
                  fontFamily: T.mono,
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 11,
                  fontWeight: 600,
                  color: on ? T.textPurple : T.textDim,
                  background: on ? 'rgba(124, 58, 237, 0.22)' : T.rowBg,
                  borderRadius: 999,
                  padding: '1px 7px',
                }}
              >
                {count}
              </span>
            )}
          </button>
        )
      })}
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

  const isDesktop = useMediaQuery('(min-width: 860px)')
  const isWideRow = useMediaQuery('(min-width: 640px)')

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
  const entry = { balance, loading, onRegister: register, onOpen: open }
  const tables = sngs.filter((s) => !s.startsAt)
  const tournaments = sngs.filter((s) => s.startsAt)
    .sort((a, b) => Number(Boolean(b.myRegistered)) - Number(Boolean(a.myRegistered)))

  // On desktop, the Create panel is always visible in the right sidebar, so the left column always shows a game list.
  const activeListTab = isDesktop && tab === 'create'
    ? (createKind === 'tournament' ? 'tournaments' : 'games')
    : tab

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
      {/* Top bar — desktop integrates Games/Tournaments inline; mobile keeps stacked nav */}
      <div style={{
        borderBottom: isDesktop ? `1px solid ${T.borderRow}` : 'none',
        flexShrink: 0,
      }}>
        <div
          className="lobby-shell"
          style={{
            paddingTop: 'max(16px, env(safe-area-inset-top))',
            paddingBottom: isDesktop ? 14 : 10,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 24, minWidth: 0 }}>
            <div style={{ fontFamily: T.syne, fontSize: 22, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em', flexShrink: 0 }}>
              ATOM POKER
            </div>
            {isDesktop && (
              <NavTabs
                tab={activeListTab}
                setTab={setTab}
                tablesCount={tables.length}
                tournamentsCount={tournaments.length}
              />
            )}
          </div>

          {me && (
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
                padding: '0 15px',
                cursor: 'pointer',
                flexShrink: 0,
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              <AtomLogo size={15} style={{ color: T.textAmber }} />
              <span style={{
                fontFamily: BigInt(balance) === 0n ? T.sans : T.mono,
                fontVariantNumeric: 'tabular-nums',
                fontSize: 14,
                fontWeight: 700,
                color: T.textAmberBright,
              }}>
                {BigInt(balance) === 0n ? 'Deposit' : formatAtom(balance)}
              </span>
              {isWideRow && BigInt(balance) > 0n && (
                <span style={{ fontFamily: T.mono, fontSize: 11, fontWeight: 600, color: T.textAmber }}>
                  ATOM
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Mobile navigation bar (< 860px): Games | Tournaments + right-aligned + New */}
      {!isDesktop && (
        <div style={{
          borderBottom: `1px solid ${T.borderRow}`,
          flexShrink: 0,
        }}>
          <div
            className="lobby-shell"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingBottom: 10,
            }}
          >
            <NavTabs
              tab={tab}
              setTab={setTab}
              tablesCount={tables.length}
              tournamentsCount={tournaments.length}
            />

            <button
              className="tactile-btn"
              role="tab"
              aria-selected={tab === 'create'}
              onClick={() => (tab === 'create' ? setTab(createKind === 'tournament' ? 'tournaments' : 'games') : openCreate())}
              style={{
                minHeight: 44,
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
        </div>
      )}

      {/* Main workspace — 2 columns on PC (>= 860px), single column on mobile */}
      <div className="menu-scroll" style={{ flex: 1, overflowY: 'auto' }}>
        <div className="lobby-shell lobby-body">
          {(isDesktop || tab !== 'create') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              {isDesktop && (
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', padding: '0 2px 4px' }}>
                  <h2 style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 700, color: T.textSecondary, letterSpacing: '-0.01em' }}>
                    {activeListTab === 'games' ? 'Open Sit & Go tables' : 'Upcoming tournaments'}
                  </h2>
                  <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 12, color: T.textDim }}>
                    {activeListTab === 'games'
                      ? `${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`
                      : `${tournaments.length} ${tournaments.length === 1 ? 'event' : 'events'}`}
                  </span>
                </div>
              )}

              {activeListTab === 'games' && (tables.length === 0
                ? <Empty>No open tables</Empty>
                : tables.map((sng) => (
                  <TableCard
                    key={sng.id}
                    sng={sng}
                    onCancel={cancel}
                    isAdmin={me?.isAdmin ?? false}
                    isWideRow={isWideRow}
                    {...entry}
                  />
                )))}

              {activeListTab === 'tournaments' && (tournaments.length === 0
                ? <Empty>No upcoming tournaments</Empty>
                : tournaments.map((sng) => (
                  <TournamentCard
                    key={sng.id}
                    sng={sng}
                    isWideRow={isWideRow}
                    {...entry}
                  />
                )))}
            </div>
          )}

          {(isDesktop || tab === 'create') && (
            <aside className="lobby-create-aside" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {isDesktop ? (
                <div style={{ ...card, padding: 18, gap: 14 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ fontFamily: T.sans, fontSize: 15, fontWeight: 700, color: T.textPrimary, letterSpacing: '-0.01em' }}>
                      Create game
                    </div>
                    <div style={{ fontFamily: T.sans, fontSize: 12, color: T.textMuted }}>
                      Start a Sit &amp; Go table or schedule a tournament
                    </div>
                  </div>
                  <Segmented
                    options={[{ value: 'sng', label: 'Sit & Go' }, { value: 'tournament', label: 'Tournament' }]}
                    value={createKind}
                    onChange={setCreateKind}
                  />
                  {createKind === 'sng'
                    ? <CreateTable loading={loading} onCreate={createTable} embedded />
                    : <CreateTournament loading={loading} onCreate={createTournament} embedded />}
                </div>
              ) : (
                <>
                  <Segmented
                    options={[{ value: 'sng', label: 'Sit & Go' }, { value: 'tournament', label: 'Tournament' }]}
                    value={createKind}
                    onChange={setCreateKind}
                  />
                  {createKind === 'sng'
                    ? <CreateTable loading={loading} onCreate={createTable} />
                    : <CreateTournament loading={loading} onCreate={createTournament} />}
                </>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  )
}
