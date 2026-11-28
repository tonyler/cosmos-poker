import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import { DepositButton } from '../components/ui/DepositButton.js'
import { Atom, Button, Field, Segmented, card, inputStyle } from '../components/ui/kit.js'
import { BuyInField, TableCreateForm } from '../components/lobby/TableCreateForm.js'
import { LobbyNavigation, lobbyContentStyle } from '../components/lobby/LobbyNavigation.js'
import { ChessLobby } from '../components/chess/ChessLobby.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart } from '../lib/format.js'

type LobbyGame = 'poker' | 'chess'

const SEATS = [4, 5, 6].map((n) => ({ value: n, label: String(n) }))
type Stakes = 'all' | 'free' | 'atom'
const STAKES: { value: Stakes; label: string }[] = [
  { value: 'all', label: 'All stakes' },
  { value: 'free', label: 'Free' },
  { value: 'atom', label: 'ATOM' },
]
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
        <rect x="26" y="6" width="24" height="33" rx="4.5" fill="#251d4c" stroke="rgba(240,200,32,0.50)" strokeWidth="1.2" />
        <text x="31" y="17" fill="#ffffff" fontSize="9" fontWeight="700" fontFamily="JetBrains Mono, monospace">K</text>
        <path d="M38 22.5 42 27l-4 4.5-4-4.5 4-4.5Z" fill="#a78bfa" opacity="0.92" />
      </g>
    </svg>
  )
}

/** The next quarter hour at least 30 minutes away, as a datetime-local value. */
function defaultStart(): string {
  const date = new Date(Date.now() + 30 * 60_000)
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

/** Compact right-aligned action for single-row lobby tiles. */
function RowAction({ sng, balance, loading, onRegister, onOpen, signedIn, onDeposit }: {
  sng: SngInfo; balance: string; loading: boolean; onRegister: (id: string) => void; onOpen: (id: string) => void; signedIn: boolean; onDeposit: () => void
}) {
  if (!signedIn && sng.status === 'open' && sng.registeredCount < sng.maxPlayers) {
    return (
      <Button onClick={() => onRegister(sng.id)} style={{ width: 'auto', minWidth: 96, padding: '0 18px' }}>
        Join
      </Button>
    )
  }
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
    const shortfall = entryCost(sng) - BigInt(balance)
    return (
      <DepositButton compact onClick={onDeposit}>
        +{formatAtom(String(shortfall))} ATOM
      </DepositButton>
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

function TableCard({ sng, onCancel, isAdmin, ...entry }: Parameters<typeof RowAction>[0] & { onCancel: (id: string) => void; isAdmin: boolean; onDeposit: () => void }) {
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

function CreateTable({ loading, onCreate }: { loading: boolean; onCreate: (buyInAtom: string, addBots: boolean, maxPlayers: number) => void }) {
  const [buyIn, setBuyIn] = useState('0')
  const [bots, setBots] = useState(true)
  const [players, setPlayers] = useState(6)
  return (
    <TableCreateForm
      buyIn={buyIn}
      setBuyIn={setBuyIn}
      bot={{ label: 'Add bots', checked: bots, onChange: setBots }}
      loading={loading}
      onCreate={(amount, addBots) => onCreate(amount, addBots, players)}
    >
      <Field label="Players">
        <Segmented options={SEATS} value={players} onChange={setPlayers} mono />
      </Field>
    </TableCreateForm>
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
        <BuyInField value={buyIn} onChange={setBuyIn} />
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
  const token = useStore((s) => s.token)
  const me = useStore((s) => s.me)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const tab = useStore((s) => s.lobbyTab)
  const setTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)
  const lobbyGame = useStore(s => s.lobbyGame)
  const setLobbyGame = useStore(s => s.setLobbyGame)

  const [sngs, setSngs] = useState<SngInfo[] | null>(null)
  const [listFailed, setListFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [createKind, setCreateKind] = useState<'sng' | 'tournament'>('sng')
  const [stakes, setStakes] = useState<Stakes>('all')
  const requestVersionRef = useRef(0)

  const refresh = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    if (token) api.me(token).then((m) => { if (requestVersion === requestVersionRef.current) setMe(m) }).catch(() => {})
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

  const requireAuth = () => { if (!token) { setScreen('connect'); return false }; return true }
  const open = (sngId: string) => setScreen('waiting', { sngId })
  const register = (sngId: string) => { if (!requireAuth()) return; run(async () => {
    try {
      await api.register(token!, sngId)
    } catch (error) {
      void refresh()
      throw error
    }
    open(sngId)
  }, 'Registration failed') }
  const cancel = (sngId: string) => { if (!requireAuth()) return; run(async () => { await api.cancelSng(token!, sngId); await refresh() }, "Couldn't cancel") }
  const createTable = (buyInAtom: string, addBots: boolean, maxPlayers: number) => {
    if (!requireAuth()) return
    run(async () => { open((await api.createSng(token!, buyInAtom, addBots, maxPlayers)).id) }, "Couldn't create table")
  }
  const createTournament = (buyInAtom: string, startsAt: string) => {
    if (!requireAuth()) return
    run(async () => { open((await api.createTournament(token!, buyInAtom, startsAt)).id) }, "Couldn't create tournament")
  }

  const balance = me?.availableBalanceUatom ?? me?.balanceUatom ?? '0'
  const needsDeposit = me && BigInt(balance) === 0n
  const entry = { balance, loading, onRegister: register, onOpen: open, signedIn: Boolean(me), onDeposit: () => setScreen('wallet') }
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
      background: `radial-gradient(ellipse 90% 42% at 50% -10%, rgba(140, 100, 255, 0.22) 0%, transparent 58%), radial-gradient(ellipse 55% 24% at 92% 0%, rgba(255, 112, 48, 0.08) 0%, transparent 60%), linear-gradient(180deg, ${T.base} 0%, ${T.roomVoid} 100%)`,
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
          <img src="logo.png" alt="ATOM Poker" style={{ width: 36, height: 36, borderRadius: 8, flexShrink: 0 }} />
          <div className="lobby-brand-wordmark" style={{
            fontFamily: T.syne,
            fontWeight: 700,
            whiteSpace: 'nowrap',
          }}>
            <span className="lobby-brand-atom" style={{ color: T.textAmberBright }}>ATOM</span>
            <span className="lobby-brand-poker" style={{ color: T.textPrimary }}>POKER</span>
          </div>
        </div>
        {!me && (
          <button
            onClick={() => setScreen('connect')}
            style={{
              height: 38,
              padding: '0 18px',
              borderRadius: 12,
              border: 'none',
              borderBottom: `3px solid ${T.purpleEdge}`,
              background: `linear-gradient(180deg, #f5d030 0%, ${T.purple} 100%)`,
              boxShadow: `inset 0 1px 0 rgba(255,255,255,0.44), 0 4px 20px rgba(0,0,0,0.45)`,
              color: '#1a0800',
              fontFamily: T.sans,
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              WebkitTapHighlightColor: 'transparent',
              flexShrink: 0,
            }}
          >
            Connect Wallet
          </button>
        )}
        {me && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {needsDeposit === true ? (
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
                  background: `linear-gradient(180deg, rgba(229, 185, 76, 0.18) 0%, rgba(229, 185, 76, 0.08) 100%)`,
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
                  : 'linear-gradient(145deg, rgba(31, 61, 35, 0.92) 0%, rgba(15, 31, 16, 0.96) 100%)',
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

      {/* Game switcher: Poker | Chess */}
      <div className="lobby-measure" style={{
        display: 'flex',
        gap: 0,
        paddingInline: 16,
        paddingBottom: 10,
        borderBottom: `1px solid ${T.borderRow}`,
        flexShrink: 0,
      }}>
        {(['poker', 'chess'] as LobbyGame[]).map((game) => {
          const on = lobbyGame === game
          return (
            <button
              key={game}
              aria-pressed={on}
              onClick={() => setLobbyGame(game)}
              style={{
                flex: 1,
                minHeight: 36,
                borderRadius: 0,
                border: 'none',
                borderBottom: on ? `2px solid ${T.textPurple}` : `2px solid transparent`,
                background: 'transparent',
                color: on ? T.textPurple : T.textMuted,
                fontFamily: T.sans,
                fontSize: 14,
                fontWeight: 700,
                letterSpacing: '0.03em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                WebkitTapHighlightColor: 'transparent',
                transition: 'color 0.15s, border-color 0.15s',
              }}
            >
              {game}
            </button>
          )
        })}
      </div>

      {/* Chess lobby */}
      {lobbyGame === 'chess' && <ChessLobby />}

      {lobbyGame === 'poker' && <>
      <LobbyNavigation
        tabs={[
          { value: 'games', label: 'Games', count: tables.length },
          { value: 'tournaments', label: 'Tournaments', count: tournaments.length },
        ]}
        tab={tab}
        onSelect={setTab}
        creating={tab === 'create'}
        onToggleCreate={() => (tab === 'create' ? setTab(createKind === 'tournament' ? 'tournaments' : 'games') : openCreate())}
      />

      {/* Main list / create panel */}
      <div className="lobby-measure" style={lobbyContentStyle}>
        {tab !== 'create' && (
          <>
            {entries.length > 0 && (
              <div style={{ width: '100%', maxWidth: 400 }}>
                <Segmented label="Filter by stakes" options={STAKES} value={stakes} onChange={setStakes} />
              </div>
            )}
            {listFailed && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span role="status" style={{ color: T.textMuted }}>Couldn't load the latest lobby.</span>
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
      </>}

      {/* Trust footer — rake, on-chain transparency, withdrawal info */}
      <div style={{
        paddingInline: 'clamp(12px, calc(18vw - 48px), 18px)',
        paddingBottom: 'max(10px, env(safe-area-inset-bottom))',
        paddingTop: 8,
        display: 'flex',
        justifyContent: 'center',
        gap: 16,
        flexShrink: 0,
        borderTop: `1px solid ${T.borderRow}`,
        flexWrap: 'wrap',
      }}>
        {[
          { label: '5% rake', title: 'House takes 5% of each buy-in as a fee' },
          { label: 'On-chain · Cosmos Hub', title: 'Funds held in ATOM on the Cosmos Hub blockchain' },
          { label: 'Non-custodial withdrawals', title: 'Withdraw to your Keplr wallet at any time' },
        ].map(({ label, title }) => (
          <span key={label} title={title} style={{
            fontFamily: T.sans, fontSize: 11, color: T.textDim, cursor: 'default',
            borderBottom: `1px dotted ${T.textDim}`,
          }}>
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}
