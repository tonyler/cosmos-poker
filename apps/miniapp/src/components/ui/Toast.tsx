import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from '../../store/index.js'
import { T } from '../../lib/tokens.js'

export function Toast() {
  const toast = useStore((s) => s.toast)
  const clearToast = useStore((s) => s.clearToast)
  const screen = useStore((s) => s.screen)

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(clearToast, 3200)
    return () => clearTimeout(id)
  }, [toast, clearToast])

  return (
    <AnimatePresence>
      {toast && (
        <motion.div
          key={toast.id}
          initial={{ opacity: 0, y: 28 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 28 }}
          transition={{ type: 'spring', stiffness: 320, damping: 28 }}
          onClick={clearToast}
          style={{
            position: 'fixed',
            // Never cover the poker action bar while a hand is live.
            bottom: screen === 'table'
              ? 'max(92px, calc(env(safe-area-inset-bottom) + 76px))'
              : 'max(28px, calc(env(safe-area-inset-bottom) + 12px))',
            // Framer Motion owns `transform` for the slide animation. Keeping
            // the toast inset from both sides avoids its animation transform
            // replacing translateX(-50%) and clipping long messages offscreen.
            left: 16,
            right: 16,
            background: T.pillBg,
            border: `1px solid ${T.borderStrong}`,
            color: T.textSecondary,
            padding: '10px 20px',
            borderRadius: 20,
            fontSize: 13,
            fontFamily: T.syne,
            fontWeight: 700,
            zIndex: 9999,
            // Keep server error messages inside small mobile viewports.
            width: 'auto',
            maxWidth: 420,
            boxSizing: 'border-box',
            textAlign: 'center',
            backdropFilter: 'blur(10px)',
            boxShadow: T.shadowPill,
            cursor: 'pointer',
            whiteSpace: 'normal',
            overflowWrap: 'anywhere',
            lineHeight: 1.35,
            maxHeight: 'min(40vh, 220px)',
            overflowY: 'auto',
          }}
        >
          {toast.message}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
