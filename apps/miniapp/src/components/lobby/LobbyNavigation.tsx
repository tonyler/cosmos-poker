import type { CSSProperties } from 'react'
import { T } from '../../lib/tokens.js'

export const lobbyContentStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '14px 16px',
  paddingBottom: 'max(24px, calc(env(safe-area-inset-bottom) + 16px))',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

export function LobbyNavigation<Tab extends string>({ tabs, tab, onSelect, creating, onToggleCreate }: {
  tabs: ReadonlyArray<{ value: Tab; label: string; count?: number }>
  tab: Tab | 'create'
  onSelect: (tab: Tab) => void
  creating: boolean
  onToggleCreate: () => void
}) {
  return (
    <div className="lobby-measure" style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      padding: '0 16px 12px',
      flexShrink: 0,
    }}>
      <div style={{ flex: 1 }}>
        {tabs.length > 0 && (
          <div role="tablist" style={{
            display: 'inline-flex',
            gap: 4,
            padding: 4,
            borderRadius: 13,
            background: T.rowBg,
            border: `1px solid ${T.border}`,
          }}>
            {tabs.map(({ value, label, count }) => {
              const on = tab === value
              return (
                <button
                  key={value}
                  role="tab"
                  aria-selected={on}
                  onClick={() => onSelect(value)}
                  style={{
                    minHeight: 36,
                    padding: '0 13px',
                    borderRadius: 9,
                    border: on ? `1px solid ${T.borderStrong}` : '1px solid transparent',
                    background: on ? T.bgPurple : 'transparent',
                    boxShadow: on ? `inset 0 1px 0 ${T.highlightEdge}` : 'none',
                    color: on ? T.textPrimary : T.textMuted,
                    fontFamily: T.sans,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    WebkitTapHighlightColor: 'transparent',
                  }}
                >
                  <span>{label}</span>
                  {count !== undefined && count > 0 && (
                    <span style={{
                      fontFamily: T.mono,
                      fontVariantNumeric: 'tabular-nums',
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: on ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.06)',
                      color: on ? T.textPrimary : T.textMuted,
                    }}>
                      {count}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <button
        className="tactile-btn"
        role="tab"
        aria-selected={creating}
        onClick={onToggleCreate}
        style={{
          minHeight: 44,
          padding: '0 16px',
          borderRadius: 12,
          border: creating ? `1px solid ${T.borderStrong}` : `1px solid ${T.borderBrass}`,
          borderBottom: creating ? `1px solid ${T.borderStrong}` : `3px solid ${T.amberEdge}`,
          background: creating
            ? T.bgPurple
            : `linear-gradient(180deg, rgba(245, 158, 11, 0.22) 0%, rgba(245, 158, 11, 0.11) 100%)`,
          boxShadow: `inset 0 1px 0 ${T.highlightEdge}`,
          color: creating ? T.textPrimary : T.textAmberBright,
          fontFamily: T.sans,
          fontSize: 13,
          fontWeight: 700,
          cursor: 'pointer',
          flexShrink: 0,
          WebkitTapHighlightColor: 'transparent',
        }}
      >
        {creating ? 'Close' : '+ New'}
      </button>
    </div>
  )
}
