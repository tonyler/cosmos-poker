import { useCallback, useEffect, useState } from 'react'
import { motion, MotionConfig } from 'framer-motion'
import { useStore } from '../store/index.js'
import { chessApi } from '../lib/chessApi.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import type { ChessMatchInfo } from '../types/chess.js'
import { T } from '../lib/tokens.js'
import { Button } from '../components/ui/kit.js'

const REASON_LABEL: Record<string, string> = {
  checkmate: 'by checkmate',
  stalemate: 'Draw — stalemate',
  resignation: 'by resignation',
  timeout: 'on time',
  timeout_insufficient_material: 'Draw — timeout with insufficient mating material',
  draw_agreement: 'Draw — agreed',
  insufficient_material: 'Draw — insufficient material',
  fifty_move: 'Draw — 50-move rule',
  threefold_repetition: 'Draw — threefold repetition',
}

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

  const handleBack = useCallback(() => {
    clearChess()
    setScreen('lobby')
  }, [clearChess, setScreen])

  useEffect(() => {
    if (!matchId) return
    let active = true
    setError(null)
    chessApi.match(token, matchId).then(
      current => { if (active) setMatch(current) },
      err => { if (active) setError(err.message) },
    )
    void api.me(token).then(me => { if (active) setMe(me) }).catch(() => {})
    return () => { active = false }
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

  if (!match?.result) {
    return (
      <div style={{ height: '100%', display: 'grid', placeContent: 'center', gap: 12, background: T.base }}>
        {matchId && <p role="status" style={{ color: T.textPrimary }}>{error ?? 'Loading result…'}</p>}
        {error && <Button onClick={() => setAttempt(n => n + 1)}>Retry</Button>}
        <Button variant="secondary" onClick={handleBack}>Back to lobby</Button>
      </div>
    )
  }

  const { result, resultReason } = match
  const myColor = userId === match.whiteUserId ? 'white' : 'black'
  const isDraw = result === 'draw'
  const iWon = result === myColor
  const reasonLabel = resultReason ? REASON_LABEL[resultReason] ?? resultReason : ''
  const playerNames = {
    white: match.playerNames?.[match.whiteUserId ?? ''] ?? 'White',
    black: match.playerNames?.[match.blackUserId ?? ''] ?? 'Black',
  }
  const pool = BigInt(match.prizePoolUatom)
  const award = isDraw ? pool / 2n : iWon ? pool : 0n

  const title = isDraw ? 'Draw' : iWon ? 'You win!' : 'You lose'
  const titleColor = isDraw ? T.textSecondary : iWon ? T.textAmberBright : T.textMuted

  return (
    <MotionConfig reducedMotion="user">
      <div style={{
        height: '100%',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 20,
        padding: '32px 20px',
        paddingBottom: 'max(36px, calc(env(safe-area-inset-bottom) + 20px))',
        background: iWon
          ? [
              'radial-gradient(ellipse 72% 34% at 50% 0%, rgba(252,211,77,0.28) 0%, rgba(245,158,11,0.09) 44%, transparent 74%)',
              `radial-gradient(ellipse 90% 55% at 50% 18%, rgba(22,97,77,0.28) 0%, ${T.base} 68%)`,
            ].join(', ')
          : `radial-gradient(ellipse 80% 42% at 50% 0%, rgba(22,97,77,0.28) 0%, ${T.base} 58%)`,
      }}>
        {/* Hero chess symbol */}
        <motion.div
          initial={{ scale: 0.7, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 200, damping: 20 }}
          style={{ fontSize: 56, lineHeight: 1 }}
          aria-hidden
        >
          {isDraw ? '🤝' : iWon ? '♔' : '♚'}
        </motion.div>

        {/* Title */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
          <div style={{
            fontFamily: T.syne,
            fontSize: iWon ? 34 : 28,
            fontWeight: 800,
            letterSpacing: '-0.02em',
            color: titleColor,
          }}>
            {title}
          </div>
          {reasonLabel && (
            <div style={{ fontFamily: T.sans, fontSize: 14, color: T.textMuted }}>
              {reasonLabel}
            </div>
          )}
        </div>

        {/* Players */}
        <div style={{
          width: '100%',
          maxWidth: 360,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}>
          {([
            { color: 'white' as const, name: playerNames.white },
            { color: 'black' as const, name: playerNames.black },
          ]).map(({ color, name }) => {
            const isMe = color === myColor
            const won = result === color
            return (
              <div key={color} style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 14,
                background: isMe ? T.bgPurple : T.cardBg,
                border: `1px solid ${won ? T.borderBrass : isMe ? T.borderStrong : T.border}`,
              }}>
                <span style={{ fontSize: 20 }} aria-hidden>{color === 'white' ? '♔' : '♚'}</span>
                <span style={{ flex: 1, fontFamily: T.sans, fontSize: 14, fontWeight: 600, color: T.textPrimary }}>
                  {name}{isMe ? ' (you)' : ''}
                </span>
                <span style={{
                  fontFamily: T.mono,
                  fontSize: 13,
                  fontWeight: 700,
                  color: won ? T.textAmberBright : isDraw ? T.textMuted : T.textDim,
                }}>
                  {won ? 'Win' : isDraw ? 'Draw' : 'Loss'}
                </span>
              </div>
            )
          })}
        </div>

        {award > 0n && <p style={{ color: T.textAmberBright, margin: 0 }}>
          {formatAtom(String(award))} ATOM credited to your balance
        </p>}
        {error && <p role="status" style={{ color: T.textRed }}>{error}</p>}
        <Button variant="secondary" onClick={() => {
          if (pgn !== null) setShowMoves(show => !show)
          else void loadMoves()
        }}>{showMoves ? 'Hide moves' : 'View moves'}</Button>
        {showMoves && <pre style={{ width: '100%', maxWidth: 360, whiteSpace: 'pre-wrap', color: T.textPrimary }}>{pgn}</pre>}
        <Button onClick={handleBack} style={{ marginTop: 8 }}>
          Back to lobby
        </Button>
      </div>
    </MotionConfig>
  )
}
