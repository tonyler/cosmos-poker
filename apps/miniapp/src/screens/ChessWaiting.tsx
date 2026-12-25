import { useEffect, useState, useCallback } from 'react'
import { useStore } from '../store/index.js'
import { ApiError } from '../lib/api.js'
import { chessApi } from '../lib/chessApi.js'
import { BackHeader, Hero, Row, Tile } from '../lounge/ui.js'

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
    <div className="lg-page">
      <BackHeader title="Chess table" onBack={() => setScreen('lobby')} />
      <div className="lg-scroll">
        <Hero />
        <div className="lg-col">
          <main className="lg-panel">
            <div className="lg-empty">
              <span className="lg-sr">Waiting for opponent</span>
              <span className="lg-spinner" aria-hidden />
              <div className="lg-clock">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</div>
              {error && <p role="status" className="lg-error">{error}</p>}
            </div>
            <Row tone="danger" lead={<Tile icon="close" color="coral" />} title={cancelling ? 'Cancelling…' : 'Cancel match'} disabled={cancelling} onClick={handleCancel} />
          </main>
        </div>
      </div>
    </div>
  )
}
