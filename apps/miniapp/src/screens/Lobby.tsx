import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'


const inputStyle = {
  display: 'block', boxSizing: 'border-box' as const, width: '100%', marginTop: 5, borderRadius: 8,
  border: `1px solid ${T.border}`, background: T.inputBg, color: T.textPrimary,
  fontFamily: T.mono, fontSize: 12, padding: '9px 10px', colorScheme: 'dark',
}
const secondaryButtonStyle = { flex: 1, borderRadius: 9, border: `1px solid ${T.border}`, background: 'transparent', color: T.textMuted, fontFamily: T.syne, fontWeight: 700, padding: '10px', cursor: 'pointer' }
const primaryButtonStyle = { flex: 1, borderRadius: 9, border: 'none', background: T.purple, color: '#fff', fontFamily: T.syne, fontWeight: 800, padding: '10px', cursor: 'pointer' }

function localDateTime(minutesFromNow: number) {
  const date = new Date(Date.now() + minutesFromNow * 60_000)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

function TournamentCard({ sng, onRegister, onOpen, loading, availableBalanceUatom }: {
  sng: SngInfo
  onRegister: (id: string) => void
  onOpen: (id: string) => void
  loading: boolean
  availableBalanceUatom: string
}) {
  const required = BigInt(sng.buyIn) + BigInt(sng.fee)
  const hasFunds = BigInt(availableBalanceUatom) >= required
  const canRegister = sng.status === 'open' && !sng.myRegistered && sng.registeredCount < sng.maxPlayers
  const checkinText = sng.checkinOpensAt && sng.checkinClosesAt
    ? `${new Date(sng.checkinOpensAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} – ${new Date(sng.checkinClosesAt).toLocaleTimeString([], { timeStyle: 'short' })}`
    : 'Check-in time to be announced'
  const startsText = sng.scheduledStartAt
    ? new Date(sng.scheduledStartAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : 'Scheduled soon'

  return <div style={{ background: 'linear-gradient(135deg, rgba(75,32,130,0.58), rgba(26,16,96,0.54))', border: `1px solid ${T.borderStrong}`, borderRadius: 16, padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 13, boxShadow: '0 8px 24px rgba(0,0,0,0.15)' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <div>
        <div style={{ fontFamily: T.syne, color: T.textPurple, fontSize: 12, fontWeight: 800, letterSpacing: '.09em', textTransform: 'uppercase', marginBottom: 4 }}>Scheduled tournament</div>
        <div style={{ fontFamily: T.syne, color: T.textPrimary, fontSize: 17, fontWeight: 800 }}>Play for the prize pool</div>
      </div>
      <div style={{ color: sng.status === 'checkin' ? T.textAmber : T.textGreen, fontFamily: T.syne, fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.05em', whiteSpace: 'nowrap' }}>{sng.status === 'open' ? 'Registration open' : sng.status === 'checkin' ? 'Check-in open' : sng.status}</div>
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <div style={{ background: T.rowBg, borderRadius: 10, padding: '9px 10px' }}><div style={{ fontFamily: T.syne, color: T.textDim, fontSize: 12, fontWeight: 700, textTransform: 'uppercase' }}>Buy-in</div><div style={{ marginTop: 3, fontFamily: T.mono, color: T.textAmber, fontSize: 14 }}>{required === 0n ? 'Free' : `${formatAtom(sng.buyIn)} ATOM`}</div></div>
      <div style={{ background: T.rowBg, borderRadius: 10, padding: '9px 10px' }}><div style={{ fontFamily: T.syne, color: T.textDim, fontSize: 12, fontWeight: 700, textTransform: 'uppercase' }}>Registered</div><div style={{ marginTop: 3, fontFamily: T.mono, color: T.textSecondary, fontSize: 14 }}>{sng.registeredCount} / {sng.maxPlayers}</div></div>
    </div>
    <div style={{ borderLeft: `2px solid ${T.purple}`, paddingLeft: 10, display: 'grid', gap: 4 }}>
      <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textSecondary }}><span style={{ color: T.textPurple, fontWeight: 800 }}>START</span> · {startsText}</div>
      <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted }}><span style={{ color: T.textAmber, fontWeight: 800 }}>CHECK-IN</span> · {checkinText}</div>
    </div>
    {sng.myRegistered ? <button onClick={() => onOpen(sng.id)} style={{ background: 'transparent', border: 'none', color: T.textPurple, fontFamily: T.syne, fontSize: 12, fontWeight: 800, textAlign: 'right', cursor: 'pointer' }}>You’re registered →</button> : canRegister ? <button onClick={() => onRegister(sng.id)} disabled={loading || !hasFunds} style={{ background: loading || !hasFunds ? 'rgba(124,58,237,.35)' : T.purple, border: 'none', color: '#fff', borderRadius: 10, padding: '10px 14px', fontFamily: T.syne, fontSize: 12, fontWeight: 800, cursor: loading || !hasFunds ? 'not-allowed' : 'pointer' }}>{hasFunds ? 'Register for tournament' : 'Insufficient funds'}</button> : null}
  </div>
}

function SngCard({
  sng,
  onRegister,
  onCancel,
  isAdmin,
  availableBalanceUatom,
  loading,
}: {
  sng: SngInfo
  onRegister: (id: string) => void
  onCancel: (id: string) => void
  isAdmin: boolean
  availableBalanceUatom: string
  loading: boolean
}) {
  const filled = sng.registeredCount >= sng.maxPlayers
  const canRegister = sng.status === 'open' && !sng.myRegistered && !filled
  const requiredUatom = BigInt(sng.buyIn) + BigInt(sng.fee)
  const hasFunds = BigInt(availableBalanceUatom) >= requiredUatom
  const isFree = requiredUatom === 0n

  return (
    <div
      style={{
              background: hasFunds ? 'rgba(26, 16, 96, 0.5)' : 'rgba(26, 16, 96, 0.25)',
        border: '1px solid rgba(167, 139, 250, 0.2)',
        borderRadius: 16,
        padding: '16px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontFamily: 'Syne, sans-serif', fontSize: 12, fontWeight: 700, color: '#9ca3af', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 3 }}>
            Table buy-in
          </div>
          <div
            style={{
              fontFamily: 'DM Mono, monospace',
              fontSize: 18,
              fontWeight: 500,
              color: '#f59e0b',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {isFree ? 'Free' : <><AtomLogo size={16} style={{ color: '#f59e0b' } as React.CSSProperties} />{formatAtom(sng.buyIn)} ATOM</>}
          </div>
          {BigInt(sng.fee) > 0n && (
            <div style={{ fontFamily: 'Syne, sans-serif', fontSize: 13, color: '#6b7280', marginTop: 2 }}>
              + {formatAtom(sng.fee)} ATOM fee
            </div>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: 4,
          }}
        >
          <div
            style={{
              fontFamily: 'Syne, sans-serif',
              fontSize: 12,
              fontWeight: 600,
              color: '#e2e8f0',
            }}
          >
            {sng.registeredCount}/{sng.maxPlayers} players
          </div>
          <div
            style={{
              display: 'flex',
              gap: 3,
            }}
          >
            {Array.from({ length: sng.maxPlayers }).map((_, i) => (
              <div
                key={i}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: i < sng.registeredCount ? '#7c3aed' : 'rgba(255,255,255,0.15)',
                }}
              />
            ))}
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div
          style={{
            fontSize: 13,
            fontFamily: 'Syne, sans-serif',
            fontWeight: 700,
            color:
              sng.status === 'open'
                ? '#059669'
                : sng.status === 'starting'
                  ? '#f59e0b'
                  : '#6b7280',
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
          }}
        >
          {sng.status === 'starting' ? 'Starting...' : sng.status}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {isAdmin && sng.status === 'open' && (
            <button
              onClick={() => onCancel(sng.id)}
              disabled={loading}
              style={{
                background: 'transparent',
                border: '1px solid rgba(220,38,38,0.4)',
                borderRadius: 10,
                color: loading ? 'rgba(220,38,38,0.3)' : '#dc2626',
                fontFamily: 'Syne, sans-serif',
                fontSize: 12,
                fontWeight: 700,
                padding: '8px 12px',
                cursor: loading ? 'not-allowed' : 'pointer',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              ✕
            </button>
          )}
          {sng.myRegistered ? (
            <div
              style={{
                fontSize: 12,
                fontFamily: 'Syne, sans-serif',
                fontWeight: 700,
                color: '#a78bfa',
              }}
            >
              Registered
            </div>
          ) : canRegister ? (
            <button
              onClick={() => onRegister(sng.id)}
              disabled={loading || !hasFunds}
              style={{
                background: loading || !hasFunds ? 'rgba(124,58,237,0.3)' : 'rgba(124,58,237,0.85)',
                border: '1px solid rgba(124,58,237,0.5)',
                borderRadius: 10,
                color: loading ? 'rgba(255,255,255,0.4)' : '#fff',
                fontFamily: 'Syne, sans-serif',
                fontSize: 12,
                fontWeight: 700,
                padding: '8px 16px',
                cursor: loading || !hasFunds ? 'not-allowed' : 'pointer',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {hasFunds ? 'Register' : 'Insufficient funds'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export function Lobby() {
  const token = useStore((s) => s.token)!
  const me = useStore((s) => s.me)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const activeTab = useStore((s) => s.lobbyTab)
  const setActiveTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)

  const [sngs, setSngs] = useState<SngInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [showBuyInPicker, setShowBuyInPicker] = useState(false)
  const [buyInAtom, setBuyInAtom] = useState('0')
  const [addBots, setAddBots] = useState(false)
  const [maxPlayers, setMaxPlayers] = useState(6)
  const [showTournamentBuilder, setShowTournamentBuilder] = useState(false)
  const [tournamentBuyIn, setTournamentBuyIn] = useState('1')
  const [tournamentPlayers, setTournamentPlayers] = useState(24)
  const [registrationUntil, setRegistrationUntil] = useState(() => localDateTime(30))
  const [checkInMinutes, setCheckInMinutes] = useState(5)
  const [playersPerTable, setPlayersPerTable] = useState(6)
  const requestVersionRef = useRef(0)

  // Refresh balance every time lobby is mounted (after games, etc.)
  useEffect(() => {
    let active = true
    api.me(token).then((me) => { if (active) setMe(me) }).catch(() => {})
    return () => { active = false }
  }, [token, setMe])

  const fetchSngs = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sngs(token)
      if (requestVersion !== requestVersionRef.current) return
      setSngs(data)
    } catch {
      // silent refresh failure
    }
  }, [token])

  useEffect(() => {
    void fetchSngs()
    const id = setInterval(fetchSngs, 3000)
    return () => {
      clearInterval(id)
      requestVersionRef.current += 1
    }
  }, [fetchSngs])

  const handleCreateTable = async () => {
    setLoading(true)
    try {
      const sng = await api.createSng(token, buyInAtom.trim(), addBots && /^0(?:\.0{1,6})?$/.test(buyInAtom.trim()), maxPlayers)
      setScreen('waiting', { sngId: sng.id })
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create table')
      setLoading(false)
    }
  }

  const handleCancel = async (sngId: string) => {
    setLoading(true)
    try {
      await api.cancelSng(token, sngId)
      await fetchSngs()
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to cancel table')
    } finally {
      setLoading(false)
    }
  }

  const handleRegister = async (sngId: string) => {
    setLoading(true)
    try {
      await api.register(token, sngId)
      setScreen('waiting', { sngId })
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Registration failed')
    } finally {
      setLoading(false)
    }
  }

  const handleCreateTournament = async () => {
    const open = new Date(registrationUntil)
    const close = new Date(open.getTime() + checkInMinutes * 60_000)
    if (Number.isNaN(open.getTime()) || !Number.isInteger(checkInMinutes) || checkInMinutes < 1 || checkInMinutes > 60 || open <= new Date()) {
      showToast('Set a future registration deadline and a 1–60 minute check-in window')
      return
    }
    if (!Number.isInteger(tournamentPlayers) || tournamentPlayers < 2 || tournamentPlayers > 60) {
      showToast('Tournament size must be between 2 and 60 players')
      return
    }
    setLoading(true)
    try {
      // Players are seated only after check-in closes. Build the elimination
      // rounds from the maximum field and one organizer setting: seats/table.
      // The actual number of tables is always based on who checked in.
      const phases: { maxPlayersPerTable: number; advanceCount: number; breakAfterMs: number }[] = []
      let remaining = tournamentPlayers
      while (remaining > playersPerTable) {
        phases.push({ maxPlayersPerTable: playersPerTable, advanceCount: 1, breakAfterMs: 0 })
        remaining = Math.ceil(remaining / playersPerTable)
      }
      phases.push({ maxPlayersPerTable: playersPerTable, advanceCount: 0, breakAfterMs: 0 })
      await api.createTournament(token, {
        buyInAtom: tournamentBuyIn.trim(), maxPlayers: tournamentPlayers,
        registrationClosesAt: open.toISOString(), checkinOpensAt: open.toISOString(), checkinClosesAt: close.toISOString(), scheduledStartAt: close.toISOString(),
        phases,
      })
      setShowTournamentBuilder(false)
      setActiveTab('tournaments')
      setScreen('lobby')
    } catch (err) {
      const message = err instanceof Error ? err.message : ''
      showToast(message.includes('Every paid place must be available')
        ? 'Choose at least 3 players per table: this tournament pays the top 3 places.'
        : message.includes('Buy-in')
        ? 'Enter a valid buy-in amount (up to 6 decimal places).'
        : message.includes('balance')
          ? 'Your balance is too low for this buy-in.'
          : message
            ? `Couldn’t create tournament: ${message}`
            : 'Couldn’t create the tournament. Please try again.')
    } finally { setLoading(false) }
  }

  const [createMode, setCreateMode] = useState<'sng' | 'tournament' | null>(null)

  const tables = sngs.filter((sng) => sng.tournamentType !== 'event')
  const tournaments = sngs.filter((sng) => sng.tournamentType === 'event')
  const myTournaments = tournaments.filter((t) => t.myRegistered)
  const openTournaments = tournaments.filter((t) => !t.myRegistered)

  const tabStyle = (active: boolean) => ({
    flex: 1,
    background: 'none',
    border: 'none',
    borderTop: active ? `2px solid ${T.purple}` : '2px solid transparent',
    color: active ? '#fff' : T.textMuted,
    fontFamily: T.syne,
    fontSize: 12,
    fontWeight: active ? 800 : 600,
    padding: '10px 0 8px',
    cursor: 'pointer',
    WebkitTapHighlightColor: 'transparent',
    letterSpacing: '0.04em',
    textTransform: 'uppercase' as const,
  })

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#0d0b1e', overflow: 'hidden' }}>
      {/* Header */}
      <div style={{ padding: '20px 20px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.06)', flexShrink: 0 }}>
        <div style={{ fontFamily: 'Syne, sans-serif', fontSize: 22, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>ATOM POKER</div>
        {me && (
          <button onClick={() => setScreen('wallet')} style={{ display: 'flex', alignItems: 'center', gap: 7, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: 24, padding: '8px 14px', cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>
            <AtomLogo size={15} style={{ color: '#f59e0b' } as React.CSSProperties} />
            <span style={{ fontFamily: 'DM Mono, monospace', fontSize: 15, fontWeight: 600, color: '#f59e0b' }}>{formatAtom(me.availableBalanceUatom ?? me.balanceUatom)}</span>
            <span style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textAmber, letterSpacing: '0.03em', opacity: 0.75 }}>AVAILABLE</span>
          </button>
        )}
      </div>

      {/* Tab bar */}
      <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.06)', flexShrink: 0 }}>
        <button style={tabStyle(activeTab === 'games')} onClick={() => setActiveTab('games')}>Games</button>
        <button style={tabStyle(activeTab === 'tournaments')} onClick={() => setActiveTab('tournaments')}>Tournaments</button>
        <button style={tabStyle(activeTab === 'create')} onClick={() => { setActiveTab('create'); setCreateMode(null) }}>Create</button>
      </div>

      {/* Deposit prompt */}
      {me && me.balanceUatom === '0' && (
        <button onClick={() => setScreen('wallet')} style={{ margin: '16px 16px 0', background: T.bgPurple, border: `1px solid ${T.border}`, borderRadius: 16, padding: '14px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexShrink: 0, width: 'calc(100% - 32px)', cursor: 'pointer', WebkitTapHighlightColor: 'transparent', textAlign: 'left' }}>
          <div>
            <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: T.textPrimary, marginBottom: 3 }}>Deposit to play</div>
            <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted, lineHeight: 1.4 }}>Send ATOM to your account to join a table</div>
          </div>
          <span style={{ color: T.textPurple, fontSize: 20, flexShrink: 0 }}>›</span>
        </button>
      )}

      {/* Tab content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>

        {/* GAMES TAB */}
        {activeTab === 'games' && <>
          {tables.length === 0 && (
            <div style={{ color: T.textDim, fontFamily: T.syne, fontSize: 14, textAlign: 'center', paddingTop: 40 }}>No tables available</div>
          )}
          {tables.map((sng) => (
            <SngCard key={sng.id} sng={sng} onRegister={handleRegister} onCancel={handleCancel} isAdmin={me?.isAdmin ?? false} availableBalanceUatom={me?.availableBalanceUatom ?? '0'} loading={loading} />
          ))}
        </>}

        {/* TOURNAMENTS TAB */}
        {activeTab === 'tournaments' && <>
          {myTournaments.length > 0 && <>
            <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textPurple, letterSpacing: '0.06em', textTransform: 'uppercase' }}>My registrations</div>
            {myTournaments.map((sng) => <TournamentCard key={sng.id} sng={sng} onRegister={handleRegister} onOpen={(id) => setScreen('waiting', { sngId: id })} loading={loading} availableBalanceUatom={me?.availableBalanceUatom ?? '0'} />)}
            {openTournaments.length > 0 && <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textMuted, letterSpacing: '0.06em', textTransform: 'uppercase', marginTop: 4 }}>Open</div>}
          </>}
          {openTournaments.map((sng) => <TournamentCard key={sng.id} sng={sng} onRegister={handleRegister} onOpen={(id) => setScreen('waiting', { sngId: id })} loading={loading} availableBalanceUatom={me?.availableBalanceUatom ?? '0'} />)}
          {tournaments.length === 0 && (
            <div style={{ color: T.textDim, fontFamily: T.syne, fontSize: 14, textAlign: 'center', paddingTop: 40 }}>No tournaments scheduled</div>
          )}
        </>}

        {/* CREATE TAB */}
        {activeTab === 'create' && <>
          {/* Two icon buttons */}
          {createMode === null && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, paddingTop: 8 }}>
              {/* SNG icon */}
              <button onClick={() => { setCreateMode('sng'); setShowBuyInPicker(true) }} style={{ background: 'rgba(26,16,96,0.5)', border: `1px solid ${T.borderStrong}`, borderRadius: 20, padding: '28px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>
                <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
                  <ellipse cx="20" cy="22" rx="16" ry="10" stroke="#a78bfa" strokeWidth="1.5" fill="rgba(124,58,237,0.15)" />
                  <ellipse cx="20" cy="18" rx="16" ry="10" stroke="#a78bfa" strokeWidth="1.5" fill="rgba(124,58,237,0.25)" />
                  <circle cx="20" cy="18" r="6" fill="rgba(124,58,237,0.4)" stroke="#c4b5fd" strokeWidth="1" />
                </svg>
                <div>
                  <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: '#fff', marginBottom: 3 }}>Sit &amp; Go</div>
                  <div style={{ fontFamily: T.syne, fontSize: 12, color: T.textMuted }}>Start a new table</div>
                </div>
              </button>
              {/* Tournament icon */}
              <button onClick={() => { setCreateMode('tournament'); setShowTournamentBuilder(true) }} style={{ background: 'linear-gradient(135deg, rgba(75,32,130,0.4), rgba(26,16,96,0.4))', border: `1px solid ${T.borderStrong}`, borderRadius: 20, padding: '28px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>
                <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
                  <path d="M20 6l3.09 6.26L30 13.27l-5 4.87 1.18 6.86L20 21.77l-6.18 3.23L15 18.14 10 13.27l6.91-1.01L20 6z" stroke="#f59e0b" strokeWidth="1.5" fill="rgba(245,158,11,0.2)" strokeLinejoin="round" />
                  <rect x="15" y="32" width="10" height="2" rx="1" fill="#a78bfa" />
                  <rect x="17.5" y="26" width="5" height="6" rx="1" fill="rgba(167,139,250,0.4)" />
                </svg>
                <div>
                  <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: '#fff', marginBottom: 3 }}>Tournament</div>
                  <div style={{ fontFamily: T.syne, fontSize: 12, color: T.textMuted }}>Schedule an event</div>
                </div>
              </button>
            </div>
          )}

          {/* SNG form */}
          {createMode === 'sng' && showBuyInPicker && (
            <div style={{ background: 'rgba(26,16,96,0.5)', border: `1px solid ${T.border}`, borderRadius: 14, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: T.textPrimary }}>Table buy-in</div>
              <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted }}>Every player joins for this amount. Enter 0 for a free table.</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input aria-label="Table buy-in in ATOM" inputMode="decimal" value={buyInAtom} onChange={(event) => { const value = event.target.value; setBuyInAtom(value); if (!/^0(?:\.0{1,6})?$/.test(value.trim())) setAddBots(false) }} placeholder="0" style={{ flex: 1, minWidth: 0, borderRadius: 9, border: `1px solid ${T.border}`, background: '#0d0b1e', color: T.textPrimary, fontFamily: T.mono, fontSize: 15, padding: '10px 12px' }} />
                <span style={{ fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: T.textAmber }}>ATOM</span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 9, color: /^0(?:\.0{1,6})?$/.test(buyInAtom.trim()) ? T.textPrimary : T.textDim, fontFamily: T.syne, fontSize: 12, fontWeight: 700 }}>
                <input type="checkbox" checked={addBots} disabled={!/^0(?:\.0{1,6})?$/.test(buyInAtom.trim())} onChange={(event) => setAddBots(event.target.checked)} />
                Add bots to fill this free table
              </label>
              <div>
                <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted, marginBottom: 6 }}>Players at table</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {[4, 5, 6].map((n) => (
                    <button key={n} onClick={() => setMaxPlayers(n)} style={{ flex: 1, borderRadius: 9, border: maxPlayers === n ? '1px solid rgba(124,58,237,0.7)' : `1px solid ${T.border}`, background: maxPlayers === n ? 'rgba(124,58,237,0.25)' : 'transparent', color: maxPlayers === n ? '#a78bfa' : T.textMuted, fontFamily: T.syne, fontSize: 13, fontWeight: 700, padding: '8px', cursor: 'pointer' }}>{n} players</button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => { setShowBuyInPicker(false); setCreateMode(null) }} style={secondaryButtonStyle}>Cancel</button>
                <button onClick={handleCreateTable} disabled={loading} style={{ ...primaryButtonStyle, opacity: loading ? .5 : 1 }}>{buyInAtom.trim() === '0' ? 'Create free table' : 'Create table'}</button>
              </div>
            </div>
          )}

          {/* Tournament form */}
          {createMode === 'tournament' && showTournamentBuilder && (
            <div style={{ background: T.cardBg, border: `1px solid ${T.borderStrong}`, borderRadius: 16, padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ fontFamily: T.syne, fontSize: 17, fontWeight: 800, color: T.textPrimary }}>Create tournament</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9 }}>
                <label style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted }}>Buy-in (ATOM)<input inputMode="decimal" value={tournamentBuyIn} onChange={(e) => setTournamentBuyIn(e.target.value)} style={inputStyle} /><span style={{ display: 'block', marginTop: 4, color: T.textDim, fontSize: 12 }}>Enter 0 for a free tournament.</span></label>
                <label style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted }}>Max players<input type="number" min={2} max={60} value={tournamentPlayers} onChange={(e) => setTournamentPlayers(Number(e.target.value))} style={inputStyle} /></label>
              </div>
              <div>
                <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted, marginBottom: 6 }}>Registration closes</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }}>
                  <input type="date" value={registrationUntil.slice(0, 10)} onChange={(e) => setRegistrationUntil(e.target.value + 'T' + registrationUntil.slice(11, 16))} style={inputStyle} />
                  <input type="time" value={registrationUntil.slice(11, 16)} onChange={(e) => setRegistrationUntil(registrationUntil.slice(0, 10) + 'T' + e.target.value)} style={{ ...inputStyle, width: 'auto' }} />
                </div>
              </div>
              <label style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted }}>Check-in window (minutes)<input type="number" min={1} max={60} value={checkInMinutes} onChange={(e) => setCheckInMinutes(Number(e.target.value))} style={inputStyle} /><span style={{ display: 'block', marginTop: 4, color: T.textDim, fontSize: 12 }}>Players confirm attendance after registration closes. No-shows forfeit their buy-in.</span></label>
              <div style={{ background: T.rowBg, border: `1px solid ${T.borderRow}`, borderRadius: 12, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: T.textSecondary, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Table seating</div>
                <label style={{ fontFamily: T.syne, fontSize: 13, color: T.textMuted }}>Players per table<select value={playersPerTable} onChange={(e) => setPlayersPerTable(Number(e.target.value))} style={inputStyle}>{[4,5,6].map((n) => <option key={n} value={n}>{n} players</option>)}</select><span style={{ display: 'block', marginTop: 4, color: T.textDim, fontSize: 12 }}>After check-in, we automatically create balanced tables and handle all later rounds.</span></label>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => { setShowTournamentBuilder(false); setCreateMode(null) }} style={secondaryButtonStyle}>Cancel</button>
                <button onClick={handleCreateTournament} disabled={loading} style={{ ...primaryButtonStyle, opacity: loading ? .5 : 1 }}>{loading ? 'Creating…' : 'Create & register'}</button>
              </div>
            </div>
          )}
        </>}
      </div>
    </div>
  )
}
