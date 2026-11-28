import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { T } from '../lib/tokens.js'
import { ApiError } from '../lib/api.js'
import { chessApi } from '../lib/chessApi.js'
import { Button } from '../components/ui/kit.js'

export function ChessWaiting() {
  const setScreen = useStore((s) => s.setScreen)
  const clearChess = useStore((s) => s.clearChess)
  const chessMatchId = useStore((s) => s.chessMatchId)
  const token = useStore((s) => s.token)!
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    const timer = setInterval(() => setElapsed((e) => e + 1), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!chessMatchId) {
      setScreen('lobby')
      return
    }
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      try {
        const match = await chessApi.match(token, chessMatchId)
        if (!active) return
        setError(null)
        if (match.status === 'running') setScreen('chess')
        if (match.status === 'finished') setScreen('chess-result')
        if (match.status === 'cancelled') {
          clearChess()
          setScreen('lobby')
        }
      } catch (err) {
        if (!active) return
        if (err instanceof ApiError && err.status === 404) {
          clearChess()
          setScreen('lobby')
          return
        }
        setError(err instanceof Error ? err.message : "Couldn't check match status")
      }
      if (active) timer = setTimeout(check, 2_000)
    }
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [token, chessMatchId, clearChess, setScreen])

  const handleCancel = useCallback(async () => {
    if (!chessMatchId) return
    setCancelling(true)
    try {
      await chessApi.cancelMatch(token, chessMatchId)
      if (useStore.getState().screen === 'chess-waiting') {
        clearChess()
        setScreen('lobby')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't cancel match")
    } finally {
      setCancelling(false)
    }
  }, [token, chessMatchId, clearChess, setScreen])

  return (
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 24,
      background: `radial-gradient(ellipse 80% 50% at 50% 30%, rgba(22, 97, 77, 0.3) 0%, ${T.base} 65%)`,
      padding: '24px 20px',
    }}>
      {/* Chess piece spinner */}
      <motion.div
        animate={{ rotate: 360 }}
        transition={{ duration: 2.5, repeat: Infinity, ease: 'linear' }}
        style={{ fontSize: 44, lineHeight: 1, color: T.textPurple }}
        aria-hidden
      >
        ♟
      </motion.div>

      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center' }}>
        <div style={{ fontFamily: T.syne, fontSize: 24, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em' }}>
          Waiting for opponent
        </div>
        <div style={{ fontFamily: T.sans, fontSize: 14, color: T.textMuted }}>
          Match ID: {chessMatchId?.slice(0, 8)}…
        </div>
        <div style={{ fontFamily: T.mono, fontSize: 13, color: T.textDim }}>
          {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
        </div>
      </div>

      <div style={{
        padding: '14px 20px',
        borderRadius: 14,
        background: T.cardBg,
        border: `1px solid ${T.border}`,
        fontFamily: T.sans,
        fontSize: 13,
        color: T.textMuted,
        textAlign: 'center',
        maxWidth: 280,
        lineHeight: 1.5,
      }}>
        Your match is listed in the chess lobby.
      </div>

      {error && <p role="status" style={{ color: T.textRed }}>{error}</p>}
      <Button variant="secondary" disabled={cancelling} onClick={handleCancel} style={{ width: 'auto', minWidth: 160 }}>
        {cancelling ? 'Cancelling…' : 'Cancel match'}
      </Button>
    </div>
  )
}
