import { useState, useEffect, useRef } from 'react'
import { TableCreateForm } from '../lobby/TableCreateForm.js'
import { formatAtom } from '../../lib/atoms.js'
import { getCoinDenom } from '../../lib/network.js'
import { chessApi } from '../../lib/chessApi.js'
import { useStore } from '../../store/index.js'
import { PayingRow, PickRow, Row, Tile } from '../../lounge/ui.js'
import { Icon } from '../../lounge/icons.js'
import type { ChessMatchInfo } from '../../types/chess.js'

const TIME_CONTROLS = [
  { value: '5+0', label: '5 min' },
  { value: '5+3', label: '5+3' },
  { value: '10+0', label: '10 min' },
]

type ChessLobbyTab = 'games' | 'create'

function formatTimeControl(initialMs: number, incrementMs: number): string {
  const m = Math.floor(initialMs / 60000)
  const s = Math.floor(incrementMs / 1000)
  return s > 0 ? `${m}+${s}` : `${m} min`
}

const entryCost = (match: ChessMatchInfo) => BigInt(match.buyInUatom) + BigInt(match.feeUatom)

function MatchRow({ match, mine, busy, paying, paidOpen, onJoin }: {
  match: ChessMatchInfo; mine: boolean; busy: boolean; paying: boolean; paidOpen: boolean; onJoin: (match: ChessMatchInfo) => void
}) {
  const tc = formatTimeControl(match.timeControl.initialTimeMs, match.timeControl.incrementMs)
  const entry = entryCost(match)
  const free = entry === 0n
  const closed = !free && !paidOpen && !mine
  return (
    <li>
      {paying ? <PayingRow /> : (
        <Row
          lead={<Tile icon="knight" color={free ? 'mint' : 'coral'} />}
          title={free
            ? <span className="lg-price lg-price--free">Free</span>
            : <span className="lg-price">{formatAtom(String(entry))} <small>{getCoinDenom()}</small></span>}
          info={<span className="lg-chip"><Icon name="clock" size={14} />{tc}</span>}
          end={mine ? 'Open' : closed
            ? <><Icon name="lock" size={18} /><span className="lg-sr">Not open yet</span></>
            : <span className="lg-sr">Join</span>}
          disabled={busy || closed}
          onClick={() => onJoin(match)}
        />
      )}
    </li>
  )
}

export function ChessLobby({ paidOpen }: { paidOpen: boolean }) {
  const token = useStore((s) => s.token)
  const setScreen = useStore((s) => s.setScreen)
  const setChessMatch = useStore((s) => s.setChessMatch)
  const showToast = useStore((s) => s.showToast)

  const [tab, setTab] = useState<ChessLobbyTab>('games')
  const [addBot, setAddBot] = useState(true)
  const [createError, setCreateError] = useState<string | null>(null)
  const [matches, setMatches] = useState<ChessMatchInfo[]>([])
  const activeMatchId = useStore((s) => s.me?.activeChessMatchId)
  const myId = useStore((s) => s.me?.id)
  const [loadError, setLoadError] = useState<string | null>(null)
  // ponytail: no loading spinner — show empty state instantly, matches pop in when ready
  const [joining, setJoining] = useState(false)
  const [creating, setCreating] = useState(false)
  // The id of the match being paid for, or 'new' while creating one.
  const [payingId, setPayingId] = useState<string | null>(null)
  const actingRef = useRef(false)
  const [timeControl, setTimeControl] = useState('5+0')
  const [buyIn, setBuyIn] = useState('0')

  useEffect(() => {
    if (tab !== 'games') return
    let active = true
    const load = async () => {
      try {
        const data = await chessApi.listMatches(token)
        if (active) {
          setMatches(data)
          setLoadError(null)
        }
      } catch (err) {
        if (active) setLoadError(err instanceof Error ? err.message : "Couldn't load chess matches")
      }
    }
    void load()
    const id = setInterval(load, 3000)
    return () => { active = false; clearInterval(id) }
  }, [tab, token])

  const handleCreate = async (amount: string, withBot: boolean) => {
    if (!token) { setScreen('connect'); return }
    if (actingRef.current) return
    actingRef.current = true
    setCreating(true)
    const paid = Number(amount) > 0
    setPayingId(paid ? 'new' : null)
    useStore.setState({ paying: paid })
    setCreateError(null)
    try {
      const [minutes, seconds] = timeControl.split('+').map(Number)
      const match = await chessApi.createMatch(token, amount, {
        initialTimeMs: minutes * 60_000, incrementMs: seconds * 1_000,
      }, withBot)
      setChessMatch(match.id)
      setScreen(match.status === 'running' ? 'chess' : 'chess-waiting')
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Couldn't create match")
    } finally {
      actingRef.current = false
      setCreating(false)
      setPayingId(null)
      useStore.setState({ paying: false })
    }
  }

  const handleJoin = async (match: ChessMatchInfo) => {
    if (!token) { setScreen('connect'); return }
    if (actingRef.current) return
    actingRef.current = true
    const mine = match.creatorId === myId
    setJoining(true)
    const paid = !mine && entryCost(match) > 0n
    setPayingId(paid ? match.id : null)
    useStore.setState({ paying: paid })
    try {
      const current = mine ? match : await chessApi.joinMatch(token, match.id)
      setChessMatch(current.id)
      setScreen(current.status === 'finished' ? 'chess-result' : current.status === 'running' ? 'chess' : 'chess-waiting')
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Couldn't join match")
    } finally {
      actingRef.current = false
      setJoining(false)
      setPayingId(null)
      useStore.setState({ paying: false })
    }
  }

  const toggleCreate = () => {
    setCreateError(null)
    setTab(tab === 'create' ? 'games' : 'create')
  }

  return (
    <>
      {tab === 'create' ? (
        <>
          <Row tone="back" lead={<Tile icon="back" />} title="New match" end={<span className="lg-sr">Back</span>} onClick={toggleCreate} />
          <TableCreateForm
            noun="match"
            paidOpen={paidOpen}
            buyIn={buyIn}
            setBuyIn={setBuyIn}
            bot={{ label: 'Bot', checked: addBot, onChange: setAddBot }}
            loading={creating || joining}
            paying={payingId === 'new'}
            onCreate={handleCreate}
          >
            <PickRow label="Time" lead={<Tile icon="clock" />} options={TIME_CONTROLS} value={timeControl} onChange={setTimeControl} />
          </TableCreateForm>
          {createError && <p role="alert" className="lg-error">{createError}</p>}
        </>
      ) : <>
        <Row tone={myId ? 'main' : undefined} lead={<Tile icon="plus" color="sun" />} title="New match" onClick={toggleCreate} />
        {activeMatchId && !matches.some(match => match.id === activeMatchId) && (
          <Row lead={<Tile icon="knight" />} title="Resume match" onClick={() => {
            setChessMatch(activeMatchId)
            setScreen('chess-waiting')
          }} />
        )}
        {matches.length > 0 && (
          <ul className="lg-list" aria-label="Open matches">
            {matches.map((m) => (
              <MatchRow key={m.id} match={m} mine={m.creatorId === myId} busy={joining || creating} paying={payingId === m.id} paidOpen={paidOpen} onJoin={handleJoin} />
            ))}
          </ul>
        )}

        {loadError && <p role="status" className="lg-status">{loadError}</p>}
        {!loadError && matches.length === 0 && <p className="lg-status">No open matches</p>}
      </>}
    </>
  )
}
