import { useEffect, useRef, useCallback, useState } from 'react'
import { useStore } from '../store/index.js'
import { chessApi } from '../lib/chessApi.js'
import { SocketManager } from '../lib/socket.js'
import { getWsUrl } from '../lib/network.js'
import { ChessBoard } from '../components/chess/ChessBoard.js'
import { CapturedPieces } from '../components/chess/CapturedPieces.js'
import { ChessActionBar } from '../components/chess/ChessActionBar.js'
import { ChessOverlay } from '../components/chess/ChessOverlay.js'
import { Piece } from '../components/chess/Piece.js'
import { ChessTable3D } from '../components/chess/ChessTable3D.js'
import { useTableView } from '../components/table/tableView.js'
import { chessSound } from '../lib/chessSound.js'
import { Row, Tile } from '../lounge/ui.js'
import type { ChessWireView, MoveUCI } from '../types/chess.js'

const WS_URL = () => getWsUrl()

export function ChessScreen() {
  const token = useStore((s) => s.token)!
  const chessMatchId = useStore((s) => s.chessMatchId)!
  const chessView = useStore((s) => s.chessView)
  const replaceChessView = useStore((s) => s.replaceChessView)
  const clearChess = useStore((s) => s.clearChess)
  const setScreen = useStore((s) => s.setScreen)
  const showToast = useStore((s) => s.showToast)
  const [socketStatus, setSocketStatus] = useState('connecting')
  const [settlementPending, setSettlementPending] = useState(false)
  const [retiring, setRetiring] = useState(false)
  const [players, setPlayers] = useState<{ white: string; black: string }>({ white: 'White', black: 'Black' })
  const [moveHistory, setMoveHistory] = useState<{ uci: string; san: string }[]>([])
  const socketRef = useRef<SocketManager | null>(null)
  const table = useTableView()
  const areaRef = useRef<HTMLDivElement>(null)
  const [userIds, setUserIds] = useState<{ white: string; black: string }>({ white: '', black: '' })

  const goToLobby = useCallback(() => {
    clearChess()
    setScreen('lobby')
  }, [clearChess, setScreen])

  const handleMessage = useCallback((raw: unknown) => {
    const msg = raw as { type: string; matchId?: string; view?: ChessWireView; reason?: string }
    if (msg.matchId !== chessMatchId) return
    if (msg.type === 'chess_state' && msg.view) {
      const v = msg.view
      const previous = useStore.getState().chessView
      const lastMove = v.moves[v.moves.length - 1]?.uci ?? null
      replaceChessView({
        matchId: v.matchId, fen: v.fen, botMatch: v.botMatch, myColor: v.color, turn: v.turn,
        whiteTimeMs: v.clocks.white, blackTimeMs: v.clocks.black,
        legalMoves: v.legalMoves, lastMove, inCheck: v.inCheck,
        status: v.status === 'active' ? 'playing' : 'finished',
        result: v.result, resultReason: v.resultReason ?? (v.result ? v.status : null),
        drawOffer: v.drawOfferedBy,
      })
      setMoveHistory(v.moves)
      setSettlementPending(false)
      if (previous?.status !== 'finished' && v.result) chessSound.play('game-over')
      else if (previous?.fen && previous.fen !== v.fen) {
        const pieceCount = (fen: string) => fen.split(' ')[0].replace(/[^a-z]/gi, '').length
        chessSound.play(pieceCount(previous.fen) > pieceCount(v.fen) ? 'capture' : 'move')
        if (v.inCheck) chessSound.play('check')
      }
    } else if (msg.type === 'chess_cancelled') {
      showToast('Match cancelled')
      goToLobby()
    } else if (msg.type === 'chess_settlement_pending') {
      setSettlementPending(true)
    } else if (msg.type === 'chess_rejected') {
      showToast(msg.reason ?? 'Chess action declined')
    }
  }, [chessMatchId, replaceChessView, goToLobby, showToast])

  useEffect(() => {
    const socket = new SocketManager(WS_URL(), token, handleMessage, setSocketStatus)
    socketRef.current = socket
    return () => { socket.destroy(); socketRef.current = null }
  }, [token, handleMessage])

  // A result may settle while this socket is offline or after the live room closes.
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      try {
        const match = await chessApi.match(token, chessMatchId)
        if (!active) return
        setPlayers({
          white: match.playerNames?.[match.whiteUserId ?? ''] ?? 'White',
          black: match.playerNames?.[match.blackUserId ?? ''] ?? 'Black',
        })
        setUserIds({ white: match.whiteUserId ?? '', black: match.blackUserId ?? '' })
        if (match.roomStatus === 'needs_review') setSettlementPending(true)
        if (match.status === 'finished' && useStore.getState().chessView?.status !== 'finished') {
          setScreen('chess-result')
          return
        }
        if (match.status === 'cancelled') {
          goToLobby()
          return
        }
      } catch {
        // Keep the board available while the connection recovers.
      }
      if (active && (!useStore.getState().chessView || socketStatus !== 'connected' || settlementPending)) {
        timer = setTimeout(check, 3_000)
      }
    }
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [token, chessMatchId, chessView?.status, socketStatus, settlementPending, setScreen, goToLobby])

  const send = useCallback((message: object) => {
    if (!socketRef.current?.send({ ...message, matchId: chessMatchId })) {
      showToast('Reconnecting to the match…')
    }
  }, [chessMatchId, showToast])

  const handleMove = useCallback((uci: MoveUCI) => {
    send({ type: 'chess_move', from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
  }, [send])

  const handleOfferDraw = useCallback(() => send({ type: 'chess_draw_offer' }), [send])
  const handleRespondDraw = useCallback((accept: boolean) => {
    send({ type: accept ? 'chess_draw_accept' : 'chess_draw_decline' })
  }, [send])

  // Let the last position and its badge sink in, then move on by itself.
  const finished = chessView?.status === 'finished'
  useEffect(() => {
    if (!finished) return
    const id = setTimeout(() => setScreen('chess-result'), 1800)
    return () => clearTimeout(id)
  }, [finished, setScreen])

  if (!chessView) {
    return (
      <div className="lg lg-page" data-screen="chess">
        <div className="lg-splash">
          <span className="lg-spinner" aria-hidden />
          <p role="status" className="lg-status">{settlementPending ? 'Finalizing…' : 'Connecting…'}</p>
          <div style={{ width: '100%', maxWidth: 420 }}>
            <Row title="Back to lobby" lead={<Tile icon="back" />} tone="back" onClick={goToLobby} />
          </div>
        </div>
      </div>
    )
  }

  const myColor = chessView.myColor
  const oppColor = myColor === 'white' ? 'black' : 'white'
  const clockOf = (color: 'white' | 'black') => color === 'white' ? chessView.whiteTimeMs : chessView.blackTimeMs
  const player = (color: 'white' | 'black', low: boolean) => (
    <div className="lg-player">
      <span className="cb-side" role="img" aria-label={color}><Piece type="king" color={color} /></span>
      <div>
        <b>{players[color]}</b>
        <CapturedPieces view={chessView} side={color === 'white' ? 'black' : 'white'} />
      </div>
      <ClockBadge ms={clockOf(color)} active={chessView.turn === color} low={low} />
    </div>
  )

  const boardOff = socketStatus !== 'connected' || settlementPending || retiring

  return (
    <div className="lg lg-page lg-chess" data-screen="chess" data-3d={table.view3d || undefined}>
      {table.view3d && (
        // The same cat every time you meet the same player.
        <ChessTable3D view={chessView} onMove={handleMove} disabled={boardOff} opponentId={userIds[oppColor] || chessMatchId} area={areaRef} onFail={table.fail} />
      )}
      {player(oppColor, false)}

      <div ref={areaRef} className="lg-board">
        {!table.view3d && <ChessBoard view={chessView} onMove={handleMove} disabled={boardOff} />}
        <ChessOverlay view={chessView} />
      </div>

      {player(myColor, clockOf(myColor) < 30_000)}

      {settlementPending && <p role="status" className="lg-status">Finalizing…</p>}
      {socketStatus !== 'connected' && chessView.status === 'playing' && (
        <p role="status" className="lg-status">Reconnecting…</p>
      )}

      {/* Confirming a resignation takes the place of the actions, it never stacks on them. */}
      {retiring && chessView.status === 'playing' ? (
        <div className="t3-rows">
          <button type="button" className="t3-row t3-fold" onClick={() => { setRetiring(false); send({ type: 'chess_resign' }) }}>⚑ Confirm resignation</button>
          <button type="button" className="t3-row" onClick={() => setRetiring(false)}>Keep playing</button>
        </div>
      ) : (
        <ChessActionBar
          view={chessView}
          disabled={socketStatus !== 'connected' || settlementPending}
          onResign={() => setRetiring(true)}
          onOfferDraw={handleOfferDraw}
          onRespondDraw={handleRespondDraw}
        />
      )}

      {table.view3d === false && (
        <div className="t3-rows"><button type="button" className="t3-row" onClick={table.toggle}>3D table</button></div>
      )}

      {moveHistory.length > 0 && <MoveHistoryStrip moves={moveHistory} />}
    </div>
  )
}

function MoveHistoryStrip({ moves }: { moves: { san: string }[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollTo?.({ left: ref.current.scrollWidth, behavior: 'smooth' })
  }, [moves.length])

  return (
    <div ref={ref} className="lg-strip" aria-label="Moves">
      {moves.map((m, i) => (
        <span key={i} data-last={i === moves.length - 1 || undefined}>
          {i % 2 === 0 && <i>{Math.floor(i / 2) + 1}.</i>}
          {m.san}
        </span>
      ))}
    </div>
  )
}

function ClockBadge({ ms, active, low }: { ms: number; active: boolean; low: boolean }) {
  const totalSec = Math.ceil(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return <time className="lg-time" data-on={active || undefined} data-low={low || undefined}>{`${m}:${String(s).padStart(2, '0')}`}</time>
}
