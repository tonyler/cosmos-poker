import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import { AtomLogo } from '../components/ui/AtomLogo.js'
import { Atom, Empty, IconButton, Screen, card } from '../components/ui/kit.js'
import type { LobbyTab, SngInfo } from '../types.js'
import { T } from '../lib/tokens.js'
import { formatStart } from '../lib/format.js'

const TABS: { value: LobbyTab; label: string }[] = [
  { value: 'tables', label: 'Tables' },
  { value: 'tournaments', label: 'Tournaments' },
]

function Seats({ filled, max }: { filled: number; max: number }) {
  return (
    <div style={{ display: 'flex', gap: 3 }} aria-label={`${filled} of ${max} seats`}>
      {Array.from({ length: max }, (_, i) => (
        <div key={i} style={{ width: 8, height: 8, borderRadius: '50%', background: i < filled ? T.purple : 'rgba(255,255,255,0.15)' }} />
      ))}
    </div>
  )
}

/** Where a game stands, on the right of its row. */
function State({ sng }: { sng: SngInfo }) {
  const text = (children: string, color: string) => <span style={{ fontFamily: T.ui, fontSize: 13, fontWeight: 700, color }}>{children}</span>
  if (sng.status === 'starting') return text('Starting…', T.textAmber)
  if (sng.status === 'running') return text('Live', T.textGreen)
  if (sng.startsAt) return text(formatStart(sng.startsAt), T.textMuted)
  return <Seats filled={sng.registeredCount} max={sng.maxPlayers} />
}

/** One game: the buy-in, where it stands, and whether I'm in. Tap to open. */
function Row({ sng, onOpen }: { sng: SngInfo; onOpen: (id: string) => void }) {
  return (
    <button
      onClick={() => onOpen(sng.id)}
      style={{
        ...card, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 64,
        cursor: 'pointer', textAlign: 'left', WebkitTapHighlightColor: 'transparent',
        ...(sng.myRegistered ? { borderColor: T.purple, background: T.bgPurple } : {}),
      }}
    >
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <Atom uatom={sng.buyIn} size={18} />
        {BigInt(sng.fee) > 0n && <span style={{ fontFamily: T.mono, fontSize: 12, color: T.textDim }}>+{formatAtom(sng.fee)}</span>}
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        {sng.startsAt && sng.status === 'open' && <span style={{ fontFamily: T.mono, fontSize: 13, color: T.textMuted }}>{sng.registeredCount}</span>}
        <State sng={sng} />
      </span>
    </button>
  )
}

function Balance({ uatom, onOpen }: { uatom: string; onOpen: () => void }) {
  const empty = BigInt(uatom) === 0n
  return (
    <button aria-label="Wallet" onClick={onOpen} style={{ height: 40, display: 'flex', alignItems: 'center', gap: 7, background: T.bgAmber, border: `1px solid ${T.borderAmber}`, borderRadius: 20, padding: '0 14px', cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>
      <AtomLogo size={15} style={{ color: T.textAmber }} />
      <span style={{ fontFamily: empty ? T.ui : T.mono, fontSize: 15, fontWeight: 700, color: T.textAmber }}>{empty ? 'Deposit' : formatAtom(uatom)}</span>
    </button>
  )
}

export function Lobby() {
  const token = useStore((s) => s.token)!
  const me = useStore((s) => s.me)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const tab = useStore((s) => s.lobbyTab)
  const setTab = useStore((s) => s.setLobbyTab)

  const [sngs, setSngs] = useState<SngInfo[] | null>(null)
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

  const open = (sngId: string) => setScreen('waiting', { sngId })
  const create = () => setScreen('create')
  const games = (sngs ?? [])
    .filter((s) => (tab === 'tournaments') === Boolean(s.startsAt))
    // Mine first.
    .sort((a, b) => Number(Boolean(b.myRegistered)) - Number(Boolean(a.myRegistered)))

  return (
    <Screen
      title="ATOM POKER"
      actions={<>
        {me && <Balance uatom={me.availableBalanceUatom ?? me.balanceUatom} onOpen={() => setScreen('wallet')} />}
        <IconButton label="New game" onClick={create}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        </IconButton>
      </>}
    >
      <div role="tablist" style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        {TABS.map(({ value, label }) => (
          <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)} style={{
            background: tab === value ? T.bgPurple : 'none', border: `1px solid ${tab === value ? T.border : 'transparent'}`, borderRadius: 20,
            color: tab === value ? T.textPrimary : T.textMuted, fontFamily: T.ui, fontSize: 14, fontWeight: 700,
            padding: '8px 14px', cursor: 'pointer', WebkitTapHighlightColor: 'transparent',
          }}>{label}</button>
        ))}
      </div>

      {sngs !== null && (games.length === 0
        ? <Empty action={tab === 'tournaments' ? 'New tournament' : 'New table'} onAction={create} />
        : <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>{games.map((sng) => <Row key={sng.id} sng={sng} onOpen={open} />)}</div>)}
    </Screen>
  )
}
