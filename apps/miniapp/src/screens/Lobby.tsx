import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import type { SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart } from '../lib/format.js'

const FREE = /^0(?:\.0{1,6})?$/

/** The next quarter hour at least 30 minutes away, as a datetime-local value. */
function defaultStart(): string {
  const date = new Date(Date.now() + 30 * 60_000)
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

function SngCard({
  sng,
  onRegister,
  onOpen,
  onCancel,
  isAdmin,
  availableBalanceUatom,
  loading,
}: {
  sng: SngInfo
  onRegister: (id: string) => void
  onOpen: (id: string) => void
  onCancel: (id: string) => void
  isAdmin: boolean
  availableBalanceUatom: string
  loading: boolean
}) {
  const requiredUatom = BigInt(sng.buyIn) + BigInt(sng.fee)
  const hasFunds = BigInt(availableBalanceUatom) >= requiredUatom
  const canRegister = !sng.myRegistered && sng.registeredCount < sng.maxPlayers
  const disabled = loading || !hasFunds

  return (
    <div style={{ background: hasFunds ? T.cardBg : T.cardBgMuted, border: `1px solid ${T.border}`, borderRadius: 16, padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontFamily: T.mono, fontSize: 18, color: T.textAmber, display: 'flex', alignItems: 'center', gap: 6 }}>
          {requiredUatom === 0n ? 'Free' : <><AtomLogo size={16} style={{ color: T.textAmber } as React.CSSProperties} />{formatAtom(sng.buyIn)}</>}
          {BigInt(sng.fee) > 0n && <span style={{ fontSize: 13, color: T.textDim }}>+ {formatAtom(sng.fee)} fee</span>}
        </div>
        {sng.startsAt ? (
          <div style={{ fontFamily: T.syne, fontSize: 13, color: sng.status === 'open' ? T.textSecondary : T.textGreen }}>
            {sng.status === 'open' ? `${formatStart(sng.startsAt)} · ${sng.registeredCount} / ${sng.maxPlayers}` : 'Live'}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 3 }}>
            {Array.from({ length: sng.maxPlayers }).map((_, i) => (
              <div key={i} style={{ width: 8, height: 8, borderRadius: '50%', background: i < sng.registeredCount ? T.purple : 'rgba(255,255,255,0.15)' }} />
            ))}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {isAdmin && (
          <button onClick={() => onCancel(sng.id)} disabled={loading} aria-label="Cancel table" style={{ background: 'transparent', border: `1px solid ${T.borderRed}`, borderRadius: 10, color: T.red, fontFamily: T.syne, fontSize: 12, fontWeight: 700, padding: '8px 12px', cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.4 : 1 }}>✕</button>
        )}
        {sng.myRegistered ? (
          <button onClick={() => onOpen(sng.id)} style={{ background: 'transparent', border: 'none', fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: T.textPurple, padding: '8px 4px', cursor: 'pointer' }}>Joined ›</button>
        ) : canRegister ? (
          <button onClick={() => onRegister(sng.id)} disabled={disabled} style={{ background: T.purple, border: 'none', borderRadius: 10, color: '#fff', fontFamily: T.syne, fontSize: 12, fontWeight: 700, padding: '8px 16px', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1 }}>
            {hasFunds ? 'Join' : 'Insufficient funds'}
          </button>
        ) : null}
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
  const [buyInAtom, setBuyInAtom] = useState('0')
  const [addBots, setAddBots] = useState(false)
  const [maxPlayers, setMaxPlayers] = useState(6)
  const [kind, setKind] = useState<'table' | 'tournament'>('table')
  const [startsAt, setStartsAt] = useState(defaultStart)
  const requestVersionRef = useRef(0)
  const isFree = FREE.test(buyInAtom.trim())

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

  const handleCreate = async () => {
    setLoading(true)
    try {
      const sng = kind === 'tournament'
        ? await api.createTournament(token, buyInAtom.trim(), new Date(startsAt).toISOString())
        : await api.createSng(token, buyInAtom.trim(), addBots && isFree, maxPlayers)
      setScreen('waiting', { sngId: sng.id })
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create')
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
      showToast(err instanceof Error ? err.message : 'Could not join table')
    } finally {
      setLoading(false)
    }
  }

  const tabStyle = (active: boolean) => ({
    flex: 1,
    background: 'none',
    border: 'none',
    borderTop: active ? `2px solid ${T.purple}` : '2px solid transparent',
    color: active ? T.textPrimary : T.textMuted,
    fontFamily: T.syne,
    fontSize: 12,
    fontWeight: active ? 800 : 600,
    padding: '10px 0 8px',
    cursor: 'pointer',
    WebkitTapHighlightColor: 'transparent',
    letterSpacing: '0.04em',
    textTransform: 'uppercase' as const,
  })

  const choiceStyle = (selected: boolean) => ({
    flex: 1, borderRadius: 9, border: `1px solid ${selected ? T.borderStrong : T.border}`,
    background: selected ? T.bgPurple : 'transparent', color: selected ? T.textPurple : T.textMuted,
    fontFamily: T.syne, fontSize: 13, fontWeight: 700, padding: '10px', cursor: 'pointer',
  })

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.base, overflow: 'hidden' }}>
      <div style={{ padding: '20px 20px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${T.borderRow}`, flexShrink: 0 }}>
        <div style={{ fontFamily: T.syne, fontSize: 22, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em' }}>ATOM POKER</div>
        {me && (
          <button onClick={() => setScreen('wallet')} aria-label="Wallet" style={{ display: 'flex', alignItems: 'center', gap: 7, background: T.bgAmber, border: `1px solid ${T.borderAmber}`, borderRadius: 24, padding: '8px 14px', cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>
            <AtomLogo size={15} style={{ color: T.textAmber } as React.CSSProperties} />
            <span style={{ fontFamily: T.mono, fontSize: 15, fontWeight: 600, color: T.textAmber }}>{formatAtom(me.availableBalanceUatom ?? me.balanceUatom)}</span>
          </button>
        )}
      </div>

      <div style={{ display: 'flex', borderBottom: `1px solid ${T.borderRow}`, flexShrink: 0 }}>
        <button style={tabStyle(activeTab === 'games')} onClick={() => setActiveTab('games')}>Games</button>
        <button style={tabStyle(activeTab === 'create')} onClick={() => setActiveTab('create')}>Create</button>
      </div>

      {me && me.balanceUatom === '0' && (
        <button onClick={() => setScreen('wallet')} style={{ margin: '16px 16px 0', background: T.bgPurple, border: `1px solid ${T.border}`, borderRadius: 16, padding: '14px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, width: 'calc(100% - 32px)', cursor: 'pointer', WebkitTapHighlightColor: 'transparent', fontFamily: T.syne, fontSize: 13, fontWeight: 800, color: T.textPrimary }}>
          Deposit to play
          <span style={{ color: T.textPurple, fontSize: 20 }}>›</span>
        </button>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {activeTab === 'games' && <>
          {sngs.length === 0 && (
            <div style={{ color: T.textDim, fontFamily: T.syne, fontSize: 14, textAlign: 'center', paddingTop: 40 }}>No open games</div>
          )}
          {sngs.map((sng) => (
            <SngCard key={sng.id} sng={sng} onRegister={handleRegister} onOpen={(id) => setScreen('waiting', { sngId: id })} onCancel={handleCancel} isAdmin={me?.isAdmin ?? false} availableBalanceUatom={me?.availableBalanceUatom ?? '0'} loading={loading} />
          ))}
        </>}

        {activeTab === 'create' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <button onClick={() => setKind('table')} style={choiceStyle(kind === 'table')}>Table</button>
              <button onClick={() => setKind('tournament')} style={choiceStyle(kind === 'tournament')}>Tournament</button>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, borderRadius: 9, border: `1px solid ${T.border}`, background: T.inputBg, padding: '0 12px' }}>
              <input aria-label="Buy-in in ATOM" inputMode="decimal" value={buyInAtom} onChange={(event) => setBuyInAtom(event.target.value)} placeholder="0" style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', color: T.textPrimary, fontFamily: T.mono, fontSize: 15, padding: '12px 0', outline: 'none' }} />
              <span style={{ fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: T.textAmber }}>ATOM</span>
            </label>
            {kind === 'table' ? <>
              <div style={{ display: 'flex', gap: 6 }}>
                {[4, 5, 6].map((n) => (
                  <button key={n} onClick={() => setMaxPlayers(n)} style={choiceStyle(maxPlayers === n)}>{n} players</button>
                ))}
              </div>
              {isFree && (
                <button onClick={() => setAddBots(!addBots)} aria-pressed={addBots} style={choiceStyle(addBots)}>{addBots ? '✓ Bots' : 'Bots'}</button>
              )}
            </> : (
              <input aria-label="Start time" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} style={{ borderRadius: 9, border: `1px solid ${T.border}`, background: T.inputBg, color: T.textPrimary, fontFamily: T.mono, fontSize: 15, padding: '11px 12px', colorScheme: 'dark' }} />
            )}
            <button onClick={handleCreate} disabled={loading} style={{ borderRadius: 9, border: 'none', background: T.purple, color: '#fff', fontFamily: T.syne, fontWeight: 800, padding: '12px', cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.5 : 1 }}>{kind === 'table' ? 'Create table' : 'Create tournament'}</button>
          </div>
        )}
      </div>
    </div>
  )
}
