import { useEffect, useRef, useCallback, useState } from 'react'
import { useStore } from '../store/index.js'
import { chessApi } from '../lib/chessApi.js'
import { SocketManager } from '../lib/socket.js'
import { ChessBoard } from '../components/chess/ChessBoard.js'
import { Button } from '../components/ui/kit.js'
import { CapturedPieces } from '../components/chess/CapturedPieces.js'
import { ChessActionBar } from '../components/chess/ChessActionBar.js'
import { ChessOverlay } from '../components/chess/ChessOverlay.js'
import { chessSound } from '../lib/chessSound.js'
import { T } from '../lib/tokens.js'
import type { ChessWireView, MoveUCI } from '../types/chess.js'

const WS_URL: string = (typeof import.meta !== 'undefined' && (import.meta as { env?: { VITE_WS_URL?: string } }).env?.VITE_WS_URL) || 'ws://localhost:4000'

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
  const [useFlatBoard] = useState(true)
  const [players, setPlayers] = useState<{ white: string; black: string }>({ white: 'White', black: 'Black' })
  const [moveHistory, setMoveHistory] = useState<{ uci: string; san: string }[]>([])
  const socketRef = useRef<SocketManager | null>(null)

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
    const socket = new SocketManager(WS_URL, token, handleMessage, setSocketStatus)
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

  const handleDone = useCallback(() => {
    setScreen('chess-result')
  }, [setScreen])

  if (!chessView) {
    return (
      <div style={{
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: T.base,
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: T.glass,
          border: `1px solid ${T.border}`,
          borderRadius: 20,
          padding: '6px 14px 6px 10px',
        }}>
          <svg width="16" height="16" viewBox="0 0 16 16" style={{ animation: 'spin 0.9s linear infinite', flexShrink: 0 }}>
            <circle cx="8" cy="8" r="6" fill="none" stroke={T.border} strokeWidth="2" />
            <path d="M8 2 A6 6 0 0 1 14 8" fill="none" stroke={T.textPurple} strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span role="status" style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 600, color: T.textPurple }}>
            {settlementPending ? 'Finalizing match…' : 'Connecting to match…'}
          </span>
          <button type="button" onClick={goToLobby}>Back to lobby</button>
          <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
      </div>
    )
  }

  const myColor = chessView.myColor
  const oppColor = myColor === 'white' ? 'black' : 'white'

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.base, overflow: 'hidden' }}>
      {/* Opponent info + clock */}
      <div style={{
        paddingTop: 'max(8px, env(safe-area-inset-top))',
        paddingLeft: 12,
        paddingRight: 12,
        paddingBottom: 4,
        background: T.glass,
        borderBottom: `1px solid ${T.border}`,
        flexShrink: 0,
        backdropFilter: 'blur(8px)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 700, color: T.textPrimary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {players[oppColor]}
            </span>
            <CapturedPieces view={chessView} side={myColor} />
          </div>
          <ClockBadge ms={myColor === 'white' ? chessView.blackTimeMs : chessView.whiteTimeMs} active={chessView.turn === oppColor} low={false} />
        </div>
      </div>

      {/* Board */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        <ChessBoard view={chessView} onMove={handleMove} flat={useFlatBoard} disabled={socketStatus !== 'connected' || settlementPending || retiring} />
        <ChessOverlay view={chessView} onDone={handleDone} />
      </div>

      {/* My info + clock */}
      <div style={{
        paddingTop: 4,
        paddingLeft: 12,
        paddingRight: 12,
        paddingBottom: 4,
        background: T.glass,
        borderTop: `1px solid ${T.border}`,
        flexShrink: 0,
        backdropFilter: 'blur(8px)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 700, color: T.textPrimary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {players[myColor]} (you)
            </span>
            <CapturedPieces view={chessView} side={oppColor} />
          </div>
          <ClockBadge ms={myColor === 'white' ? chessView.whiteTimeMs : chessView.blackTimeMs} active={chessView.turn === myColor} low={(myColor === 'white' ? chessView.whiteTimeMs : chessView.blackTimeMs) < 30_000} />
        </div>
      </div>

      {settlementPending && <p role="status" style={{ color: T.textMuted, textAlign: 'center' }}>Finalizing match…</p>}
      {socketStatus !== 'connected' && chessView.status === 'playing' && (
        <p role="status" style={{ color: T.textMuted, textAlign: 'center' }}>Reconnecting to the match…</p>
      )}
      {retiring && chessView.status === 'playing' && (
        <div style={{ display: 'flex', padding: 8, gap: 8, justifyContent: 'center' }}>
          <Button variant="secondary" onClick={() => setRetiring(false)}>Keep playing</Button>
          <Button onClick={() => { setRetiring(false); send({ type: 'chess_resign' }) }}>Confirm resignation</Button>
        </div>
      )}
      {/* Action bar */}
      <ChessActionBar
        view={chessView}
        disabled={socketStatus !== 'connected' || settlementPending || retiring}
        onResign={() => setRetiring(true)}
        onOfferDraw={handleOfferDraw}
        onRespondDraw={handleRespondDraw}
      />

      {/* Move history */}
      {moveHistory.length > 0 && <MoveHistoryStrip moves={moveHistory} />}
    </div>
  )
}

function MoveHistoryStrip({ moves }: { moves: { san: string }[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollTo({ left: ref.current.scrollWidth, behavior: 'smooth' })
  }, [moves.length])

  return (
    <div
      ref={ref}
      style={{
        display: 'flex', overflowX: 'auto', gap: 2, padding: '5px 10px',
        background: 'rgba(7,8,25,0.85)', borderTop: `1px solid ${T.border}`,
        flexShrink: 0, scrollbarWidth: 'none', alignItems: 'center', flexWrap: 'nowrap',
      }}
    >
      {moves.map((m, i) => (
        <span key={i} style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          {i % 2 === 0 && (
            <span style={{ fontFamily: T.mono, fontSize: 10, color: T.textMuted, minWidth: 18, textAlign: 'right' }}>
              {Math.floor(i / 2) + 1}.
            </span>
          )}
          <span style={{
            fontFamily: T.mono, fontSize: 12, fontWeight: 600,
            color: i === moves.length - 1 ? T.textPurple : T.textPrimary,
            padding: '1px 4px', borderRadius: 4,
            background: i === moves.length - 1 ? 'rgba(167,139,250,0.15)' : 'transparent',
          }}>
            {m.san}
          </span>
        </span>
      ))}
    </div>
  )
}

function ClockBadge({ ms, active, low }: { ms: number; active: boolean; low: boolean }) {
  const totalSec = Math.ceil(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  const label = `${m}:${String(s).padStart(2, '0')}`
  return (
    <div style={{
      padding: '5px 12px',
      borderRadius: 10,
      background: active ? (low ? T.bgRed : T.bgAmber) : T.cardBg,
      border: `1px solid ${active ? (low ? T.borderRed : T.borderAmber) : T.border}`,
      flexShrink: 0,
    }}>
      <span style={{
        fontFamily: T.mono,
        fontSize: 20,
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums',
        color: active ? (low ? T.textRed : T.textAmberBright) : T.textMuted,
        letterSpacing: '-0.02em',
      }}>
        {label}
      </span>
    </div>
  )
}
