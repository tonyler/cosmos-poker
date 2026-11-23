import { useEffect, useRef } from 'react'
import { T } from '../../lib/tokens.js'

interface GameLogProps {
  entries: string[]
  onClose: () => void
}

export function GameLog({ entries, onClose }: GameLogProps) {
  const bottomRef = useRef<HTMLDivElement>(null)

  // Auto-scroll to latest entry
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [entries.length])

  return (
    <div
      onClick={onClose}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 35,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'flex-end',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%',
          maxHeight: '65vh',
          background: T.modalBg,
          borderTop: `1px solid ${T.border}`,
          borderRadius: '16px 16px 0 0',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Scrollable log */}
        <div style={{
          overflowY: 'auto',
          padding: '14px 16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}>
          {entries.map((entry, i) => {
            const isSeparator = entry.startsWith('──')
            return (
              <div
                key={i}
                style={{
                  fontFamily: isSeparator ? T.ui : T.mono,
                  fontSize: isSeparator ? 10 : 12,
                  fontWeight: isSeparator ? 700 : 400,
                  color: isSeparator ? T.textPurple : T.textSecondary,
                  letterSpacing: isSeparator ? '0.04em' : '0.01em',
                  textAlign: isSeparator ? 'center' : 'left',
                  paddingTop: isSeparator ? 6 : 0,
                  paddingBottom: isSeparator ? 2 : 0,
                  opacity: isSeparator ? 0.7 : 1,
                }}
              >
                {entry}
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  )
}
