// One small badge over the board, up for as long as the king is in check.
import { motion, AnimatePresence } from 'framer-motion'
import { REASON_LABEL } from '../../lib/chessReason.js'
import type { ChessClientView } from '../../types/chess.js'

export function ChessOverlay({ view }: { view: ChessClientView }) {
  const over = view.status === 'finished'
  const text = over
    ? REASON_LABEL[view.resultReason ?? ''] ?? 'Game over'
    : view.inCheck ? 'Check!' : null
  return (
    <AnimatePresence>
      {text && (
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
