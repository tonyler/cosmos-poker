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
const BUYIN_PRESETS = [
  { value: '0', label: 'Free' },
  { value: '0.01', label: '0.01' },
  { value: '0.1', label: '0.1' },
  { value: '1', label: '1 ATOM' },
]
type Stakes = 'all' | 'free' | 'atom'
const STAKES: { value: Stakes; label: string }[] = [
  { value: 'all', label: 'All stakes' },
  { value: 'free', label: 'Free' },
  { value: 'atom', label: 'ATOM' },
]
const isZero = (atom: string) => /^0(?:\.0{1,6})?$/.test(atom.trim())
const entryCost = (sng: SngInfo) => BigInt(sng.buyIn) + BigInt(sng.fee)

/** Minimalist fanned Ace-King card mark in brushed brass & ivory for the empty lounge card. */
function CardsEmblem() {
  return (
    <svg width="58" height="46" viewBox="0 0 58 46" fill="none" aria-hidden style={{ display: 'block' }}>
      <g transform="rotate(-11 22 28)">
        <rect x="7" y="6" width="24" height="33" rx="4.5" fill="rgba(255,255,255,0.05)" stroke="rgba(245,158,11,0.34)" strokeWidth="1.2" />
        <text x="12" y="17" fill="#fcd34d" fontSize="9" fontWeight="700" fontFamily="DM Mono, monospace">A</text>
        <path d="M19 22c-2.6 2.8-4.2 4.3-4.2 5.8a2.3 2.3 0 0 0 3.7 1.8c-.2 1-.6 1.7-1.2 2.2h3.4c-.6-.5-1-1.2-1.2-2.2a2.3 2.3 0 0 0 3.7-1.8c0-1.5-1.6-3-4.2-5.8Z" fill="#fcd34d" opacity="0.88" />
      </g>
      <g transform="rotate(9 36 28)">
        <rect x="26" y="6" width="24" height="33" rx="4.5" fill="rgba(19,17,42,0.92)" stroke="rgba(167,139,250,0.48)" strokeWidth="1.2" />
        <text x="31" y="17" fill="#f8fafc" fontSize="9" fontWeight="700" fontFamily="DM Mono, monospace">K</text>
        <path d="M38 22.5 42 27l-4 4.5-4-4.5 4-4.5Z" fill="#34d399" opacity="0.9" />
      </g>
    </svg>
  )
}

function BuyInPresets({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const trimmed = value.trim()
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
      {BUYIN_PRESETS.map((p) => {
        const active = trimmed === p.value || (p.value === '0' && isZero(trimmed))
        return (
          <button
            key={p.value}
            type="button"
            className="tactile-btn"
            onClick={() => onChange(p.value)}
            style={{
              minHeight: 32,
              padding: '0 10px',
              borderRadius: 8,
              border: `1px solid ${active ? (p.value === '0' ? 'rgba(52,211,153,0.45)' : T.borderBrass) : T.border}`,
              background: active ? (p.value === '0' ? T.bgGreen : T.bgAmber) : T.rowBg,
              color: active ? (p.value === '0' ? T.textGreen : T.textAmberBright) : T.textMuted,
              fontFamily: p.value === '0' ? T.sans : T.mono,
              fontVariantNumeric: 'tabular-nums',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            {p.label}
          </button>
        )
      })}
    </div>
  )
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
  const hasFunds = BigInt(balance) >= entryCost(sng)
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
      <Atom uatom={sng.buyIn} size={17} free={entryCost(sng) === 0n} />
      {BigInt(sng.fee) > 0n && (
        <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 11, color: T.textDim }}>
          +{formatAtom(sng.fee)}
        </span>
      )}
    </div>
  )
}

function SeatBadge({ filled, max, free }: { filled: number; max: number; free: boolean }) {
  const pct = Math.min(100, Math.round((filled / Math.max(1, max)) * 100))
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      fontFamily: T.mono,
      fontVariantNumeric: 'tabular-nums',
      fontSize: 11,
      fontWeight: 600,
      color: T.textSecondary,
      background: T.rowBg,
      border: `1px solid ${T.borderRow}`,
      borderRadius: 8,
      padding: '3px 8px',
    }}>
      <span>{filled}/{max}</span>
      <span aria-hidden style={{
        width: 24,
        height: 4,
        borderRadius: 999,
        background: 'rgba(255,255,255,0.09)',
        overflow: 'hidden',
        display: 'inline-block',
      }}>
        <span style={{
          display: 'block',
          height: '100%',
          width: `${pct}%`,
          borderRadius: 999,
          background: free ? T.textGreen : T.textAmber,
        }} />
      </span>
    </span>
  )
}

function TableCard({ sng, onCancel, isAdmin, ...entry }: Parameters<typeof RowAction>[0] & { onCancel: (id: string) => void; isAdmin: boolean }) {
  const isFree = entryCost(sng) === 0n
  return (
    <div
      className={`lobby-card ${isFree ? 'lobby-card-free' : ''}`}
      style={{
        ...card,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '13px 13px 13px 16px',
        gap: 10,
        position: 'relative',
        overflow: 'hidden',
        background: isFree
          ? `linear-gradient(135deg, rgba(16, 185, 129, 0.07) 0%, ${T.cardBg} 42%)`
          : `linear-gradient(135deg, rgba(245, 158, 11, 0.08) 0%, ${T.cardBg} 42%)`,
        borderColor: isFree ? 'rgba(52, 211, 153, 0.16)' : 'rgba(245, 158, 11, 0.18)',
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
        boxShadow: isFree ? '0 0 10px rgba(52,211,153,0.45)' : '0 0 10px rgba(245,158,11,0.45)',
      }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Price sng={sng} />
          {sng.botsEnabled && (
            <span style={{
              fontFamily: T.sans,
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.03em',
              textTransform: 'uppercase',
              color: T.textGreen,
              background: T.bgGreen,
              border: '1px solid rgba(52,211,153,0.24)',
              borderRadius: 6,
              padding: '2px 6px',
            }}>
              Bots
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SeatBadge filled={sng.registeredCount} max={sng.maxPlayers} free={isFree} />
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
  const isFree = entryCost(sng) === 0n
  const hasPool = sng.prize_pool_uatom && BigInt(sng.prize_pool_uatom) > 0n
  const isLive = sng.status !== 'open'
  return (
    <div
      className={`lobby-card ${isFree ? 'lobby-card-free' : ''}`}
      style={{
        ...card,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '13px 13px 13px 16px',
        gap: 10,
        position: 'relative',
        overflow: 'hidden',
        background: isFree
          ? `linear-gradient(135deg, rgba(16, 185, 129, 0.07) 0%, ${T.cardBg} 42%)`
          : `linear-gradient(135deg, rgba(245, 158, 11, 0.09) 0%, ${T.cardBg} 42%)`,
        borderColor: isLive ? 'rgba(52, 211, 153, 0.28)' : isFree ? 'rgba(52, 211, 153, 0.16)' : 'rgba(245, 158, 11, 0.20)',
      }}
    >
      <div aria-hidden style={{
        position: 'absolute',
        left: 0,
        top: 10,
        bottom: 10,
        width: 3,
        borderRadius: '0 3px 3px 0',
        background: isLive ? T.textGreen : isFree ? T.textGreen : T.textAmber,
        boxShadow: isFree || isLive ? '0 0 10px rgba(52,211,153,0.45)' : '0 0 10px rgba(245,158,11,0.45)',
      }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Price sng={sng} />
          {hasPool && (
            <span style={{
              fontFamily: T.mono,
              fontVariantNumeric: 'tabular-nums',
              fontSize: 11,
              fontWeight: 600,
              color: T.textAmberBright,
              background: T.bgAmber,
              border: `1px solid ${T.borderBrass}`,
              borderRadius: 6,
              padding: '2px 7px',
            }}>
              Pool {formatAtom(sng.prize_pool_uatom!)}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SeatBadge filled={sng.registeredCount} max={sng.maxPlayers} free={isFree} />
          {sng.startsAt && (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontFamily: T.sans,
              fontSize: 12,
              fontWeight: 600,
              color: isLive ? T.textGreen : T.textMuted,
            }}>
              {isLive && <span className="lobby-live-dot" aria-hidden />}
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

function Empty({ title, subtitle, actionLabel, onAction }: { title: string; subtitle: string; actionLabel: string; onAction: () => void }) {
  return (
    <div style={{
      ...card,
      marginTop: 12,
      padding: '32px 20px',
      alignItems: 'center',
      textAlign: 'center',
      gap: 12,
      background: `radial-gradient(ellipse at 50% 0%, rgba(22, 97, 77, 0.22) 0%, ${T.cardBg} 70%)`,
      borderColor: 'rgba(245, 158, 11, 0.16)',
    }}>
      <CardsEmblem />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontFamily: T.syne, fontSize: 17, fontWeight: 700, color: T.textPrimary, letterSpacing: '-0.01em' }}>
          {title}
        </div>
        <div style={{ fontFamily: T.sans, fontSize: 13, color: T.textMuted, maxWidth: 260, lineHeight: 1.45 }}>
          {subtitle}
        </div>
      </div>
      <Button onClick={onAction} style={{ width: 'auto', minWidth: 164, marginTop: 4, padding: '0 22px' }}>
        {actionLabel}
      </Button>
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

function CreateTable({ loading, onCreate }: { loading: boolean; onCreate: (buyInAtom: string, addBots: boolean, maxPlayers: number) => void }) {
  const [buyIn, setBuyIn] = useState('0')
  const [bots, setBots] = useState(true)
  const [players, setPlayers] = useState(6)
  const free = isZero(buyIn)
  return (
    <div style={{ ...card, borderColor: 'rgba(245, 158, 11, 0.16)' }}>
      <div className="create-fields">
        <Field label="Buy-in">
          <AtomInput ariaLabel="Buy-in in ATOM" value={buyIn} onChange={setBuyIn} />
          <BuyInPresets value={buyIn} onChange={setBuyIn} />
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
    <div style={{ ...card, borderColor: 'rgba(245, 158, 11, 0.16)' }}>
      <div className="create-fields create-fields-tournament">
        <Field label="Buy-in">
          <AtomInput ariaLabel="Buy-in in ATOM" value={buyIn} onChange={setBuyIn} />
          <BuyInPresets value={buyIn} onChange={setBuyIn} />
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

  const [sngs, setSngs] = useState<SngInfo[] | null>(null)
  const [listFailed, setListFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [createKind, setCreateKind] = useState<'sng' | 'tournament'>('sng')
  const [stakes, setStakes] = useState<Stakes>('all')
  const requestVersionRef = useRef(0)

  const refresh = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    api.me(token).then((m) => { if (requestVersion === requestVersionRef.current) setMe(m) }).catch(() => {})
    try {
      const data = await api.sngs(token)
      if (requestVersion === requestVersionRef.current) {
        setSngs(data)
        setListFailed(false)
      }
    } catch {
      if (requestVersion === requestVersionRef.current) setListFailed(true)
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
  const register = (sngId: string) => run(async () => {
    try {
      await api.register(token, sngId)
    } catch (error) {
      void refresh()
      throw error
    }
    open(sngId)
  }, 'Registration failed')
  const cancel = (sngId: string) => run(async () => { await api.cancelSng(token, sngId); await refresh() }, 'Couldn’t cancel')
  const createTable = (buyInAtom: string, addBots: boolean, maxPlayers: number) =>
    run(async () => { open((await api.createSng(token, buyInAtom, addBots, maxPlayers)).id) }, 'Couldn’t create table')
  const createTournament = (buyInAtom: string, startsAt: string) =>
    run(async () => { open((await api.createTournament(token, buyInAtom, startsAt)).id) }, 'Couldn’t create tournament')

  const balance = me?.availableBalanceUatom ?? me?.balanceUatom ?? '0'
  const needsDeposit = BigInt(balance) === 0n
  const entry = { balance, loading, onRegister: register, onOpen: open }
  const tables = (sngs ?? []).filter((s) => !s.startsAt)
  const tournaments = (sngs ?? []).filter((s) => s.startsAt)
    .sort((a, b) => Number(Boolean(b.myRegistered)) - Number(Boolean(a.myRegistered)))
  const isTournament = tab === 'tournaments'
  const entries = isTournament ? tournaments : tables
  const filteredEntries = stakes === 'all' ? entries : entries.filter((sng) =>
    (entryCost(sng) === 0n) === (stakes === 'free'),
  )

  const openCreate = (kind?: 'sng' | 'tournament') => {
    setCreateKind(kind ?? (tab === 'tournaments' ? 'tournament' : 'sng'))
    setTab('create')
  }
  const profileLabel = me?.displayName ?? me?.username ?? me?.firstName ?? ''
  const profileInitials = profileLabel.replace(/^cosmos1/i, '').slice(0, 2).toUpperCase()

  return (
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: `radial-gradient(ellipse 90% 42% at 50% -10%, rgba(22, 97, 77, 0.42) 0%, transparent 64%), radial-gradient(ellipse 60% 24% at 85% 0%, rgba(245, 158, 11, 0.11) 0%, transparent 70%), linear-gradient(180deg, ${T.base} 0%, ${T.roomVoid} 100%)`,
      overflow: 'hidden',
    }}>
      {/* Top bar with brass emblem, safe-area padding & 44px wallet/profile controls */}
      <div className="lobby-measure" style={{
        paddingTop: 'max(16px, env(safe-area-inset-top))',
        paddingInline: 'clamp(12px, calc(18vw - 48px), 18px)',
        paddingBottom: 14,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 10,
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            background: `linear-gradient(145deg, rgba(245, 158, 11, 0.20) 0%, rgba(19, 17, 42, 0.92) 100%)`,
            border: `1px solid ${T.borderBrass}`,
            boxShadow: `inset 0 1px 0 ${T.highlightEdge}, 0 4px 12px rgba(0, 0, 0, 0.45)`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}>
            <AtomLogo size={18} style={{ color: T.textAmberBright }} />
          </div>
          <div className="lobby-brand-wordmark" style={{
            fontFamily: T.syne,
            fontWeight: 800,
            whiteSpace: 'nowrap',
          }}>
            <span className="lobby-brand-atom" style={{ color: T.textAmberBright }}>ATOM</span>
            <span className="lobby-brand-poker" style={{ color: T.textPrimary }}>POKER</span>
          </div>
        </div>
        {me && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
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
                  background: `linear-gradient(180deg, rgba(245, 158, 11, 0.18) 0%, rgba(245, 158, 11, 0.08) 100%)`,
                  border: `1px solid ${T.borderBrass}`,
                  boxShadow: `inset 0 1px 0 ${T.highlightEdge}, 0 4px 12px rgba(0, 0, 0, 0.35)`,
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
                width: 44,
                height: 44,
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: me.customPhoto
                  ? 'transparent'
                  : 'linear-gradient(145deg, rgba(39, 35, 71, 0.9) 0%, rgba(19, 17, 42, 0.95) 100%)',
                border: `1px solid ${me.displayName || me.customPhoto ? T.borderBrass : T.border}`,
                boxShadow: `inset 0 1px 0 ${T.highlightEdge}`,
                borderRadius: 12,
                overflow: 'hidden',
                cursor: 'pointer',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {me.customPhoto ? (
                <img src={me.customPhoto} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
              ) : profileInitials ? (
                <span style={{ fontFamily: T.sans, fontSize: 13, fontWeight: 700, color: T.textAmberBright, letterSpacing: '0.02em' }}>
                  {profileInitials}
                </span>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: T.textMuted }}>
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Lounge navigation bar: segmented Games | Tournaments + tactile + New */}
      <div className="lobby-measure" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '0 16px 12px',
        borderBottom: `1px solid ${T.borderRow}`,
        flexShrink: 0,
      }}>
        <div role="tablist" style={{
          display: 'flex',
          gap: 4,
          padding: 4,
          borderRadius: 13,
          background: T.rowBg,
          border: `1px solid ${T.border}`,
        }}>
          {([
            { value: 'games', label: 'Games', count: tables.length },
            { value: 'tournaments', label: 'Tournaments', count: tournaments.length },
          ] as const).map(({ value, label, count }) => {
            const on = tab === value
            return (
              <button
                key={value}
                role="tab"
                aria-selected={on}
                onClick={() => setTab(value)}
                style={{
                  minHeight: 36,
                  padding: '0 13px',
                  borderRadius: 9,
                  border: on ? `1px solid ${T.borderStrong}` : '1px solid transparent',
                  background: on ? T.bgPurple : 'transparent',
                  boxShadow: on ? `inset 0 1px 0 ${T.highlightEdge}` : 'none',
                  color: on ? T.textPrimary : T.textMuted,
                  fontFamily: T.sans,
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                <span>{label}</span>
                {count > 0 && (
                  <span style={{
                    fontFamily: T.mono,
                    fontVariantNumeric: 'tabular-nums',
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: on ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.06)',
                    color: on ? T.textPrimary : T.textMuted,
                  }}>
                    {count}
                  </span>
                )}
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
            minHeight: 44,
            padding: '0 16px',
            borderRadius: 12,
            border: tab === 'create' ? `1px solid ${T.borderStrong}` : `1px solid ${T.borderBrass}`,
            borderBottom: tab === 'create' ? `1px solid ${T.borderStrong}` : `3px solid ${T.amberEdge}`,
            background: tab === 'create'
              ? T.bgPurple
              : `linear-gradient(180deg, rgba(245, 158, 11, 0.22) 0%, rgba(245, 158, 11, 0.11) 100%)`,
            boxShadow: `inset 0 1px 0 ${T.highlightEdge}`,
            color: tab === 'create' ? T.textPrimary : T.textAmberBright,
            fontFamily: T.sans,
            fontSize: 13,
            fontWeight: 700,
            cursor: 'pointer',
            flexShrink: 0,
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
        gap: 12,
      }}>
        {tab !== 'create' && (
          <>
            {entries.length > 0 && (
              <div style={{ width: '100%', maxWidth: 400 }}>
                <Segmented label="Filter by stakes" options={STAKES} value={stakes} onChange={setStakes} />
              </div>
            )}
            {listFailed && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span role="status" style={{ color: T.textMuted }}>Couldn’t load the latest lobby.</span>
                <Button variant="secondary" onClick={() => void refresh()} style={{ width: 'auto' }}>Retry</Button>
              </div>
            )}
            {sngs === null && !listFailed && (
              <span role="status" style={{ color: T.textMuted }}>Loading lobby…</span>
            )}
            {sngs !== null && !listFailed && entries.length === 0 && (isTournament
              ? <Empty
                  title="No upcoming tournaments"
                  subtitle="Schedule a multi-table tournament up to 36 players and share the link."
                  actionLabel="Schedule tournament"
                  onAction={() => openCreate('tournament')}
                />
              : <Empty
                  title="No open tables"
                  subtitle="Open a free table with bots or deal a Sit & Go for ATOM stakes."
                  actionLabel="Create a table"
                  onAction={() => openCreate('sng')}
                />)}
            {entries.length > 0 && filteredEntries.length === 0 && (
              <span role="status" style={{ color: T.textMuted }}>
                {isTournament ? 'No tournaments match this filter.' : 'No tables match this filter.'}
              </span>
            )}
            {filteredEntries.length > 0 && (
              <div className="lobby-games">
                {filteredEntries.map((sng) => isTournament
                  ? <TournamentCard key={sng.id} sng={sng} {...entry} />
                  : <TableCard key={sng.id} sng={sng} onCancel={cancel} isAdmin={me?.isAdmin ?? false} {...entry} />)}
              </div>
            )}
          </>
        )}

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
