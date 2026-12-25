import { useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '../../store/index.js'
import { api } from '../../lib/api.js'
import { formatAtom } from '../../lib/atoms.js'
import { getCoinDenom } from '../../lib/network.js'
import { pokerSound } from '../../lib/sound.js'
import { PayingRow, PickRow, Row, Tile } from '../../lounge/ui.js'
import { Icon } from '../../lounge/icons.js'
import { TableCreateForm } from './TableCreateForm.js'
import type { SngInfo } from '../../types.js'

const SEATS = [4, 5, 6].map((n) => ({ value: n, label: String(n) }))
type Stakes = 'all' | 'free' | 'paid'
const STAKES: { value: Stakes; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'free', label: 'Free' },
  { value: 'paid', label: 'Paid' },
]
const entryCost = (sng: SngInfo) => BigInt(sng.buyIn) + BigInt(sng.fee)

/** The table at a glance: a little felt with its seats, lit where someone sits. */
function MiniTable({ seats, taken, mine }: { seats: number; taken: number; mine: boolean }) {
  return (
    <svg className="lg-mini" viewBox="0 0 48 48">
      <circle className="lg-felt" cx="24" cy="24" r="13" />
      {mine && <circle className="lg-chipdot" cx="24" cy="24" r="5" />}
      {Array.from({ length: seats }, (_, i) => {
        const turn = (i / seats) * 2 * Math.PI
        return <circle key={i} className="lg-seat" data-taken={i < taken || undefined} cx={24 - 19 * Math.sin(turn)} cy={24 + 19 * Math.cos(turn)} r="4" />
      })}
    </svg>
  )
}

function TableRow({ sng, loading, paying, paidOpen, isAdmin, onRegister, onOpen, onCancel }: {
  sng: SngInfo
  loading: boolean
  paying: boolean
  paidOpen: boolean
  isAdmin: boolean
  onRegister: (sng: SngInfo) => void
  onOpen: (id: string) => void
  onCancel: (id: string) => void
}) {
  const free = entryCost(sng) === 0n
  const joinable = sng.status === 'open' && sng.registeredCount < sng.maxPlayers

  let end: React.ReactNode = null
  let act: (() => void) | undefined
  if (sng.myRegistered) {
    end = <span className="lg-badge"><Icon name="check" size={16} /><span className="lg-sr">Registered</span></span>
    act = () => onOpen(sng.id)
  } else if (sng.status === 'starting') {
    end = 'Starting…'
  } else if (joinable && !free && !paidOpen) {
    end = <><Icon name="lock" size={18} /><span className="lg-sr">Not open yet</span></>
  } else if (joinable) {
    end = <span className="lg-sr">Join</span>
    if (!loading) act = () => onRegister(sng)
  } else if (sng.status === 'open') {
    end = 'Full'
  }

  return (
    <li>
      {paying ? <PayingRow /> : (
        <Row
          lead={<MiniTable seats={sng.maxPlayers} taken={sng.registeredCount} mine={Boolean(sng.myRegistered)} />}
          title={free
            ? <span className="lg-price lg-price--free">Free</span>
            : (
              <span className="lg-price">
                {formatAtom(sng.buyIn)} <small>{getCoinDenom()}</small>
                {BigInt(sng.fee) > 0n && <small>+{formatAtom(sng.fee)} fee</small>}
              </span>
            )}
          info={<>
            <span className="lg-sr">{sng.registeredCount}/{sng.maxPlayers} players</span>
            {sng.botsEnabled && <><Icon name="bot" size={18} /><span className="lg-sr">Bots</span></>}
          </>}
          end={end}
          disabled={!act}
          onClick={act}
        />
      )}
      {isAdmin && sng.status === 'open' && (
        <Row tone="danger" lead={<Tile icon="close" color="coral" />} title="Cancel table" disabled={loading} onClick={() => onCancel(sng.id)} />
      )}
    </li>
  )
}

function CreateTable({ paidOpen, loading, paying, onCreate }: {
  paidOpen: boolean
  loading: boolean
  paying: boolean
  onCreate: (buyInAtom: string, addBots: boolean, maxPlayers: number) => void
}) {
  const [buyIn, setBuyIn] = useState('0')
  const [bots, setBots] = useState(true)
  const [players, setPlayers] = useState(6)
  return (
    <TableCreateForm
      paidOpen={paidOpen}
      buyIn={buyIn} setBuyIn={setBuyIn}
      bot={{ label: 'Bots', checked: bots, onChange: setBots }}
      loading={loading}
      paying={paying}
      onCreate={(amount, addBots) => onCreate(amount, addBots, players)}
    >
      <PickRow label="Players" lead={<Tile icon="people" />} options={SEATS} value={players} onChange={setPlayers} />
    </TableCreateForm>
  )
}

export function PokerLobby({ paidOpen }: { paidOpen: boolean }) {
  const token = useStore((s) => s.token)
  const me = useStore((s) => s.me)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const tab = useStore((s) => s.lobbyTab)
  const setTab = useStore((s) => s.setLobbyTab)
  const showToast = useStore((s) => s.showToast)
  // Kept in the store so another game's tab doesn't reset the list or filter.
  const sngs = useStore((s) => s.lobbyTables)
  const stakes = useStore((s) => s.lobbyStakes)
  const setStakes = (lobbyStakes: Stakes) => useStore.setState({ lobbyStakes })

  const [listFailed, setListFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  // The id of the table being paid for, or 'new' while creating one.
  const [payingId, setPayingId] = useState<string | null>(null)
  const requestVersionRef = useRef(0)
  const actingRef = useRef(false)

  const refresh = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    try {
      const data = await api.sngs(token)
      if (requestVersion === requestVersionRef.current) {
        useStore.setState({ lobbyTables: data })
        setListFailed(false)
      }
    } catch {
      if (requestVersion === requestVersionRef.current) setListFailed(true)
    }
  }, [token])

  useEffect(() => {
    void refresh()
    const id = setInterval(refresh, 3000)
    return () => {
      clearInterval(id)
      requestVersionRef.current += 1
    }
  }, [refresh])

  /** One table action at a time, so a paid one is never sent twice. */
  const run = async (fn: () => Promise<void>, fallback: string, paidFor: string | null = null) => {
    if (actingRef.current) return
    actingRef.current = true
    setLoading(true)
    setPayingId(paidFor)
    useStore.setState({ paying: paidFor !== null })
    try {
      await fn()
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : fallback)
    } finally {
      actingRef.current = false
      setLoading(false)
      setPayingId(null)
      useStore.setState({ paying: false })
    }
  }

  // Same as chess: an action that needs a wallet opens the sign-in screen.
  const requireAuth = () => { if (!token) { setScreen('connect'); return false }; return true }
  const open = (sngId: string) => setScreen('waiting', { sngId })
  /** After joining: straight to the felt if play has begun, and never back from it. */
  const sit = (sngId: string, running: boolean) => {
    const now = useStore.getState()
    if (now.screen === 'table' && now.tableId === sngId) return
    if (!running) return open(sngId)
    pokerSound.play('ready', 'table')
    setScreen('table', { sngId, tableId: sngId })
  }
  /** After a table action: the list and the player's seat may both have changed. */
  const refreshAll = () => {
    if (token) api.me(token).then(setMe).catch(() => {})
    return refresh()
  }

  const register = (sng: SngInfo) => {
    if (!requireAuth()) return
    void run(async () => {
      try {
        const { started } = await api.register(token!, sng.id)
        await refreshAll()
        sit(sng.id, started === true)
      } catch (error) {
        void refreshAll()
        throw error
      }
    }, 'Registration failed', entryCost(sng) > 0n ? sng.id : null)
  }

  const cancel = (sngId: string) => {
    if (!requireAuth()) return
    void run(async () => { await api.cancelSng(token!, sngId); await refreshAll() }, "Couldn't cancel")
  }

  const createTable = (buyInAtom: string, addBots: boolean, maxPlayers: number) => {
    if (!requireAuth()) return
    void run(async () => {
      const result = await api.createSng(token!, buyInAtom, addBots, maxPlayers)
      sit(result.id, result.status === 'running')
    }, "Couldn't create table", Number(buyInAtom) > 0 ? 'new' : null)
  }

  const tables = sngs ?? []
  const filteredTables = stakes === 'all' ? tables : tables.filter((sng) =>
    (entryCost(sng) === 0n) === (stakes === 'free'),
  )

  return (
    <>
      {tab === 'create' ? (
      <>
        <Row tone="back" lead={<Tile icon="back" />} title="New table" end={<span className="lg-sr">Back</span>} onClick={() => setTab('games')} />
        <CreateTable paidOpen={paidOpen} loading={loading} paying={payingId === 'new'} onCreate={createTable} />
      </>
            ) : (
      <>
        <Row tone={me ? 'main' : undefined} lead={<Tile icon="plus" color="sun" />} title="New table" onClick={() => setTab('create')} />
        {tables.length > 0 && <PickRow label="Stakes" lead={<Tile icon="coin" color="sun" />} options={STAKES} value={stakes} onChange={setStakes} />}
        {listFailed && <Row lead={<Tile icon="refresh" color="coral" />} title={<span role="status">Couldn't load</span>} end="Retry" onClick={() => void refresh()} />}
        {sngs === null && !listFailed && <p role="status" className="lg-status">Loading lobby…</p>}
        {sngs !== null && !listFailed && tables.length === 0 && <p className="lg-status">No open tables</p>}
        {tables.length > 0 && filteredTables.length === 0 && (
          <p role="status" className="lg-status">No matching tables</p>
        )}
        {filteredTables.length > 0 && (
          <ul className="lg-list" aria-label="Open tables">
            {filteredTables.map((sng) => (
              <TableRow
                key={sng.id} sng={sng} loading={loading} paying={payingId === sng.id} paidOpen={paidOpen}
                isAdmin={me?.isAdmin ?? false}
                onRegister={register} onOpen={open} onCancel={cancel}
              />
            ))}
          </ul>
        )}
      </>
      )}
    </>
  )
}
