import { useEffect, useRef } from 'react'
import { T } from '../../lib/tokens.js'

interface GameLogProps {
  entries: string[]
  onClose: () => void
}

export function GameLog({ entries, onClose }: GameLogProps) {
  const bottomRef = useRef<HTMLDivElement>(null)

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
        background: 'rgba(0,0,0,0.55)',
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
          borderTop: `1px solid ${T.borderStrong}`,
          borderRadius: '18px 18px 0 0',
          boxShadow: T.shadowModal,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header with 44x44 close touch target */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 6px 6px 16px',
          borderBottom: `1px solid ${T.borderRow}`,
          flexShrink: 0,
        }}>
          <span style={{ fontFamily: T.sans, fontSize: 13, fontWeight: 700, color: T.textPurple, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            Hand Log
          </span>
          <button
            aria-label="Close log"
            onClick={onClose}
            style={{
              width: 44,
              height: 44,
              borderRadius: 10,
              background: 'none',
              border: 'none',
              color: T.textMuted,
              fontSize: 22,
              lineHeight: 1,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            ×
          </button>
        </div>

        {/* Scrollable log */}
        <div style={{
          overflowY: 'auto',
          padding: '10px 16px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}>
          {entries.length === 0 ? (
            <div style={{ fontFamily: T.sans, fontSize: 13, color: T.textDim, textAlign: 'center', padding: '16px 0' }}>
              No actions yet
            </div>
          ) : entries.map((entry, i) => {
            const isSeparator = entry.startsWith('──')
            if (isSeparator) {
              const label = entry.replace(/^─+\s*/, '').replace(/\s*─+$/, '')
              return (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    paddingTop: 8,
                    paddingBottom: 2,
                  }}
                >
                  <div style={{ flex: 1, height: 1, background: T.borderRow }} />
                  <span style={{ fontFamily: T.sans, fontSize: 11, fontWeight: 700, color: T.textPurple, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                    {label}
                  </span>
                  <div style={{ flex: 1, height: 1, background: T.borderRow }} />
                </div>
              )
            }
            return (
              <div
                key={i}
                style={{
                  fontFamily: T.mono,
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 12,
                  fontWeight: 400,
                  color: T.textSecondary,
                  lineHeight: 1.4,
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
