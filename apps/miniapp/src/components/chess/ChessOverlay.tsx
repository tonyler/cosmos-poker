// One small badge over the board. The result itself belongs to the result screen.
import { useEffect, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { REASON_LABEL } from '../../lib/chessReason.js'
import type { ChessClientView } from '../../types/chess.js'

export function ChessOverlay({ view }: { view: ChessClientView }) {
  const over = view.status === 'finished'
  const text = over
    ? REASON_LABEL[view.resultReason ?? ''] ?? 'Game over'
    : view.inCheck ? 'Check!' : null
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    setVisible(Boolean(text))
    if (!text || over) return
    const id = setTimeout(() => setVisible(false), 1500)
    return () => clearTimeout(id)
  }, [text, over, view.fen])

  return (
    <AnimatePresence>
      {visible && text && (
        <motion.div
          className="lg-check"
          role="status"
          data-over={over || undefined}
          initial={{ opacity: 0, scale: 0.7 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
        >
          {text}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
