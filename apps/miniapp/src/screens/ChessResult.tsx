import { useCallback, useEffect, useState } from 'react'
import { motion, MotionConfig } from 'framer-motion'
import { useStore } from '../store/index.js'
import { chessApi } from '../lib/chessApi.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import type { ChessMatchInfo } from '../types/chess.js'
import { getCoinDenom } from '../lib/network.js'
import { Row, Tile } from '../lounge/ui.js'
import { Piece } from '../components/chess/Piece.js'
import '../components/chess/chess.css'
import { GoldSparks } from './Result.js'
import { pgnMoves } from '../lib/pgn.js'
import { REASON_LABEL } from '../lib/chessReason.js'

export function ChessResult() {
  const matchId = useStore((s) => s.chessMatchId)
  const token = useStore((s) => s.token)!
  const userId = useStore((s) => s.me?.id)
  const setMe = useStore((s) => s.setMe)
  const clearChess = useStore((s) => s.clearChess)
  const setScreen = useStore((s) => s.setScreen)
  const [match, setMatch] = useState<ChessMatchInfo | null>(null)
  const [pgn, setPgn] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showMoves, setShowMoves] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // A long game opens on its last moves, where it was decided.
  const latest = useCallback((el: HTMLOListElement | null) => { if (el) el.scrollTop = el.scrollHeight }, [])

  const handleBack = useCallback(() => {
    clearChess()
    setScreen('lobby')
  }, [clearChess, setScreen])

  useEffect(() => {
    if (!matchId) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    setError(null)
    const load = () => chessApi.match(token, matchId).then(
      current => {
        if (!active) return
        setMatch(current)
        if (!current.result) timer = setTimeout(load, 2_000)
        else void api.me(token).then(me => { if (active) setMe(me) }).catch(() => {})
      },
      err => { if (active) setError(err.message) },
    )
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [matchId, token, setMe, attempt])

  const loadMoves = async () => {
    if (!matchId) return
    try {
      setError(null)
      const history = await chessApi.moves(token, matchId)
      setPgn(history.pgn)
      setShowMoves(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load moves")
    }
  }

  const back = <Row title="Back to lobby" lead={<Tile icon="check" />} tone="main" onClick={handleBack} />

  if (!match?.result) {
    return (
      <div className="lg lg-page">
        <div className="lg-body">
          <div className="lg-col">
            {matchId && <p role="status" className="lg-status lg-outcome">{error ?? 'Loading result…'}</p>}
            <div className="lg-foot">
              {error && <Row title="Retry" lead={<Tile icon="refresh" />} onClick={() => setAttempt(n => n + 1)} />}
              {back}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const { result, resultReason } = match
  const myColor = userId === match.whiteUserId ? 'white' : 'black'
  const isDraw = result === 'draw'
  const iWon = result === myColor
  const reason = resultReason ? REASON_LABEL[resultReason] ?? resultReason : ''
  const playerNames = {
    white: match.playerNames?.[match.whiteUserId ?? ''] ?? 'White',
    black: match.playerNames?.[match.blackUserId ?? ''] ?? 'Black',
  }
  const pool = BigInt(match.prizePoolUatom)
  const award = isDraw ? pool / 2n : iWon ? pool : 0n
  const moves = pgn === null ? [] : pgnMoves(pgn)

  return (
    <MotionConfig reducedMotion="user">
      <div className="lg lg-page">
        {iWon && <GoldSparks />}
        <div className="lg-body">
          <div className="lg-col" data-moves={showMoves || undefined}>
            <div className="lg-outcome">
              <motion.div
                initial={{ scale: 0.6, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 220, damping: 18 }}
                aria-hidden
              >
                <div className="lg-mark" data-tone={isDraw ? undefined : iWon ? 'sun' : 'coral'}>
                  {isDraw ? '½' : <span><Piece type="king" color={myColor} /></span>}
                </div>
              </motion.div>
              <h1 data-won={iWon || undefined}>{isDraw ? 'Draw' : iWon ? 'You win!' : 'You lose'}</h1>
              <div className="lg-chips">
                {reason && <span className="lg-chip">{reason}</span>}
                {award > 0n && <span className="lg-chip lg-chip--sun">+{formatAtom(String(award))} {getCoinDenom()}</span>}
              </div>
            </div>

            <ul className="lg-lines">
              {(['white', 'black'] as const).map((color) => {
                const won = result === color
                return (
                  <li key={color} data-me={color === myColor || undefined}>
                    <span className="cb-side" role="img" aria-label={color}><Piece type="king" color={color} /></span>
                    <span className="lg-name">{playerNames[color]}</span>
                    <span className="lg-amount" data-tone={won ? undefined : 'muted'}>{won ? 'Win' : isDraw ? '½' : 'Loss'}</span>
                  </li>
                )
              })}
            </ul>

            {error && <p role="alert" className="lg-error">{error}</p>}
            {showMoves && (moves.length === 0 ? <p className="lg-status">No moves</p> : (
              <ol ref={latest} className="lg-record">
                {Array.from({ length: Math.ceil(moves.length / 2) }, (_, i) => (
                  <li key={i}><i>{i + 1}.</i><span>{moves[i * 2]}</span><span>{moves[i * 2 + 1]}</span></li>
                ))}
              </ol>
            ))}

            <div className="lg-foot">
              <Row title={showMoves ? 'Hide moves' : 'View moves'} lead={<Tile icon="eye" />} pressed={showMoves} onClick={() => {
                if (pgn !== null) setShowMoves(show => !show)
                else void loadMoves()
              }} />
              {back}
            </div>
          </div>
        </div>
      </div>
    </MotionConfig>
  )
}
