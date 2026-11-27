import { useEffect, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { T } from '../../lib/tokens.js'
import type { ChessClientView } from '../../types/chess.js'

interface Props {
  view: ChessClientView
  onDone: () => void
}

function getAnnouncement(view: ChessClientView): { title: string; subtitle: string; color?: string } | null {
  if (view.inCheck && view.status === 'playing') {
    return { title: 'Check!', subtitle: '', color: T.textRed }
  }
  if (view.status === 'finished') {
    const reason = view.resultReason
    if (reason === 'checkmate') {
      const winner = view.result
      const isMe = winner === view.myColor
      return {
        title: 'Checkmate',
        subtitle: isMe ? 'You win!' : 'You lose',
        color: isMe ? T.textAmberBright : T.textMuted,
      }
    }
    if (reason === 'stalemate') return { title: 'Stalemate', subtitle: 'Draw by stalemate', color: T.textSecondary }
    if (reason === 'resignation') {
      const isMe = view.result === view.myColor
      return { title: 'Game over', subtitle: isMe ? 'You win by resignation!' : 'You resigned', color: isMe ? T.textAmberBright : T.textMuted }
    }
    if (reason === 'timeout') {
      const isMe = view.result === view.myColor
      return { title: 'Time out', subtitle: isMe ? 'You win on time!' : 'You ran out of time', color: isMe ? T.textAmberBright : T.textRed }
    }
    if (reason === 'timeout_insufficient_material') return { title: 'Draw', subtitle: 'Insufficient mating material after timeout', color: T.textSecondary }
    if (reason === 'draw_agreement') return { title: 'Draw', subtitle: 'By mutual agreement', color: T.textSecondary }
    if (reason === 'insufficient_material') return { title: 'Draw', subtitle: 'Insufficient material', color: T.textSecondary }
    if (reason === 'fifty_move') return { title: 'Draw', subtitle: '50-move rule', color: T.textSecondary }
    if (reason === 'threefold_repetition') return { title: 'Draw', subtitle: 'Threefold repetition', color: T.textSecondary }
    return { title: 'Game over', subtitle: '', color: T.textMuted }
  }
  return null
}

export function ChessOverlay({ view, onDone }: Props) {
  const announcement = getAnnouncement(view)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (announcement) {
      setVisible(true)
      // Auto-dismiss check announcement after 1.5s
      if (view.status === 'playing') {
        const id = setTimeout(() => setVisible(false), 1500)
        return () => clearTimeout(id)
      }
    } else {
      setVisible(false)
    }
  }, [announcement?.title, view.status]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!announcement) return null

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.2 }}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: view.status === 'finished' ? 'auto' : 'none',
          }}
        >
          <div
            onClick={() => { if (view.status === 'playing') setVisible(false) }}
            style={{
              padding: '24px 36px',
              borderRadius: 20,
              background: T.modalBg,
              border: `1px solid ${T.border}`,
              boxShadow: T.shadowModal,
              backdropFilter: 'blur(12px)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <div style={{
              fontFamily: T.syne,
              fontSize: 32,
              fontWeight: 800,
              color: announcement.color ?? T.textPrimary,
              letterSpacing: '-0.02em',
            }}>
              {announcement.title}
            </div>
            {announcement.subtitle && (
              <div style={{
                fontFamily: T.sans,
                fontSize: 16,
                fontWeight: 600,
                color: T.textSecondary,
              }}>
                {announcement.subtitle}
              </div>
            )}
            {view.status === 'finished' && (
              <button
                onClick={onDone}
                style={{
                  marginTop: 8,
                  padding: '10px 24px',
                  borderRadius: 12,
                  border: `1px solid ${T.borderStrong}`,
                  background: T.bgPurple,
                  color: T.textPrimary,
                  fontFamily: T.sans,
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Continue
              </button>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
