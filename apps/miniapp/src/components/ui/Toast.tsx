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
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          transition={{ type: 'spring', stiffness: 360, damping: 28 }}
          onClick={clearToast}
          style={{
            position: 'fixed',
            bottom: screen === 'table'
              ? 'max(92px, calc(env(safe-area-inset-bottom) + 78px))'
              : 'max(28px, calc(env(safe-area-inset-bottom) + 14px))',
            left: 16,
            right: 16,
            background: T.pillBg,
            border: `1px solid ${T.borderStrong}`,
            color: T.textPrimary,
            padding: '11px 18px',
            borderRadius: 16,
            fontSize: 13,
            fontFamily: T.sans,
            fontWeight: 600,
            zIndex: 9999,
            width: 'auto',
            maxWidth: 420,
            boxSizing: 'border-box',
            textAlign: 'center',
            backdropFilter: 'blur(12px)',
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
