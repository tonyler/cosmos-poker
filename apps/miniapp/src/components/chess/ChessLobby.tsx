import { useState, useEffect } from 'react'
import { T } from '../../lib/tokens.js'
import { Button, Field, Segmented, card } from '../ui/kit.js'
import { LobbyNavigation, lobbyContentStyle } from '../lobby/LobbyNavigation.js'
import { TableCreateForm } from '../lobby/TableCreateForm.js'
import { formatAtom } from '../../lib/atoms.js'
import { chessApi } from '../../lib/chessApi.js'
import { useStore } from '../../store/index.js'
import type { ChessMatchInfo } from '../../types/chess.js'

const TIME_CONTROLS = [
  { value: '5+0', label: '5 min' },
  { value: '5+3', label: '5+3' },
  { value: '10+0', label: '10 min' },
]

type ChessLobbyTab = 'games' | 'results' | 'create'

function formatTimeControl(initialMs: number, incrementMs: number): string {
  const m = Math.floor(initialMs / 60000)
  const s = Math.floor(incrementMs / 1000)
  return s > 0 ? `${m}+${s}` : `${m} min`
}

function MatchRow({ match, mine, busy, onJoin }: {
  match: ChessMatchInfo; mine: boolean; busy: boolean; onJoin: (match: ChessMatchInfo) => void
}) {
  const tc = formatTimeControl(match.timeControl.initialTimeMs, match.timeControl.incrementMs)
  const entry = BigInt(match.buyInUatom) + BigInt(match.feeUatom)
  const isFree = entry === 0n
  return (
    <div style={{
      ...card,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '12px 14px',
      gap: 10,
    }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 700, color: T.textPrimary }}>
          {tc} · {isFree ? 'Free' : `${formatAtom(String(entry))} ATOM`}
        </div>
      </div>
      <Button
        disabled={busy}
        onClick={() => onJoin(match)}
        style={{ width: 'auto', minWidth: 80, padding: '0 16px' }}
      >
        {mine ? 'Open' : isFree ? 'Join' : `Join · ${formatAtom(String(entry))} ATOM`}
      </Button>
    </div>
  )
}

export function ChessLobby() {
  const token = useStore((s) => s.token)!
  const setScreen = useStore((s) => s.setScreen)
  const setChessMatch = useStore((s) => s.setChessMatch)
  const showToast = useStore((s) => s.showToast)

  const [tab, setTab] = useState<ChessLobbyTab>('games')
  const [returnTab, setReturnTab] = useState<Exclude<ChessLobbyTab, 'create'>>('games')
  const [addBot, setAddBot] = useState(true)
  const [createError, setCreateError] = useState<string | null>(null)
  const [matches, setMatches] = useState<ChessMatchInfo[]>([])
  const activeMatchId = useStore((s) => s.me?.activeChessMatchId)
  const [results, setResults] = useState<ChessMatchInfo[] | null>(null)
  const [resultsError, setResultsError] = useState<string | null>(null)
  const myId = useStore((s) => s.me?.id)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [joining, setJoining] = useState(false)
  const [creating, setCreating] = useState(false)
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
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    const id = setInterval(load, 3000)
    return () => { active = false; clearInterval(id) }
  }, [tab, token])

  useEffect(() => {
    if (tab !== 'results') return
    let active = true
    setResults(null)
    setResultsError(null)
    chessApi.results(token).then(
      rows => { if (active) setResults(rows) },
      err => { if (active) setResultsError(err instanceof Error ? err.message : "Couldn't load recent matches") },
    )
    return () => { active = false }
  }, [tab, token])

  const handleCreate = async (amount: string, withBot: boolean) => {
    setCreating(true)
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
      setCreating(false)
    }
  }

  const handleJoin = async (match: ChessMatchInfo) => {
    setJoining(true)
    try {
      const current = match.creatorId === myId ? match : await chessApi.joinMatch(token, match.id)
      setChessMatch(current.id)
      setScreen(current.status === 'finished' ? 'chess-result' : current.status === 'running' ? 'chess' : 'chess-waiting')
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Couldn't join match")
    } finally {
      setJoining(false)
    }
  }

  const toggleCreate = () => {
    if (tab === 'create') {
      setTab(returnTab)
    } else {
      setReturnTab(tab)
      setCreateError(null)
      setTab('create')
    }
  }

  return (
    <>
      <LobbyNavigation
        tabs={[{ value: 'games', label: 'Games', count: matches.length }, { value: 'results', label: 'Results' }]}
        tab={tab}
        onSelect={setTab}
        creating={tab === 'create'}
        onToggleCreate={toggleCreate}
      />
      <div className="lobby-measure" style={lobbyContentStyle}>
        {tab === 'create' && (
          <div className="lobby-create" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <TableCreateForm
              buyIn={buyIn}
              setBuyIn={setBuyIn}
              bot={{ label: 'Add bot', checked: addBot, onChange: setAddBot }}
              loading={creating || joining}
              onCreate={handleCreate}
            >
              <Field label="Time control">
                <Segmented label="Time control" options={TIME_CONTROLS} value={timeControl} onChange={setTimeControl} mono />
              </Field>
            </TableCreateForm>
            {createError && <p role="alert" style={{ margin: 0, color: T.textRed }}>{createError}</p>}
          </div>
        )}
        {tab === 'games' && <>
          {/* Open matches */}
          {matches.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontFamily: T.sans, fontSize: 13, fontWeight: 700, color: T.textMuted, padding: '0 2px' }}>
                Open matches
              </div>
              {matches.map((m) => (
                <MatchRow key={m.id} match={m} mine={m.creatorId === myId} busy={joining || creating} onJoin={handleJoin} />
              ))}
            </div>
          )}

          {loadError && <p role="status" style={{ color: T.textMuted }}>{loadError}</p>}
          {loading && <p role="status" style={{ color: T.textMuted }}>Loading matches…</p>}
          {!loading && !loadError && matches.length === 0 && (
            <div style={{
              ...card,
              alignItems: 'center',
              textAlign: 'center',
              padding: '28px 20px',
              gap: 8,
              background: `radial-gradient(ellipse at 50% 0%, rgba(22, 97, 77, 0.18) 0%, ${T.cardBg} 70%)`,
            }}>
              <div style={{ fontSize: 28 }} aria-hidden>♟</div>
              <div style={{ fontFamily: T.syne, fontSize: 17, fontWeight: 700, color: T.textPrimary }}>
                No open matches
              </div>
              <div style={{ fontFamily: T.sans, fontSize: 13, color: T.textMuted }}>
                Open a free match with a bot or wait for another player to join.
              </div>
              <Button onClick={toggleCreate} style={{ width: 'auto', minWidth: 164, marginTop: 4, padding: '0 22px' }}>Create a table</Button>
            </div>
          )}
          {activeMatchId && !matches.some(match => match.id === activeMatchId) && (
            <Button variant="secondary" onClick={() => {
              setChessMatch(activeMatchId)
              setScreen('chess-waiting')
            }}>Resume match</Button>
          )}
        </>}
        {tab === 'results' && <>
          {resultsError && <p role="status" style={{ color: T.textMuted }}>{resultsError}</p>}
          {!results && !resultsError && <p role="status" style={{ color: T.textMuted }}>Loading results…</p>}
          {results?.length === 0 && <p style={{ color: T.textMuted }}>No completed matches.</p>}
          {results?.map(match => (
            <Button key={match.id} variant="secondary" onClick={() => {
              setChessMatch(match.id)
              setScreen('chess-result')
            }}>
              {match.result === 'draw' ? 'Draw' : (match.result === 'white' ? match.whiteUserId : match.blackUserId) === myId
                ? 'Win' : 'Loss'}
              {match.finishedAt && ` · ${new Date(match.finishedAt).toLocaleDateString()}`}
            </Button>
          ))}
        </>}
      </div>
    </>
  )
}
