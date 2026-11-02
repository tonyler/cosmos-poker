import { useStore } from '../../store/index.js'
import type { ActionType } from '../../types.js'

const PRE_ACTIONS: { action: ActionType; label: string }[] = [
  { action: 'fold', label: 'Fold' },
  { action: 'check', label: 'Check if free' },
  { action: 'call', label: 'Call' },
]

export function PreActionBar() {
  // ponytail: pre-action buttons disabled for now — remove this line to re-enable
  return <div style={{ minHeight: 64 }} />

  const preAction = useStore((s) => s.preAction) // eslint-disable-line react-hooks/rules-of-hooks
  const setPreAction = useStore((s) => s.setPreAction) // eslint-disable-line react-hooks/rules-of-hooks

  return (
    <div
      data-testid="pre-action-bar"
      style={{
        display: 'flex',
        gap: 8,
        justifyContent: 'center',
        padding: '8px 12px',
      }}
    >
      {PRE_ACTIONS.map(({ action, label }) => {
        const selected = preAction === action
        return (
          <button
            key={action}
            onClick={() => setPreAction(selected ? null : action)}
            style={{
              flex: 1,
              minHeight: 40,
              borderRadius: 10,
              border: selected
                ? '2px solid #a78bfa'
                : '1px solid rgba(255,255,255,0.2)',
              background: selected ? 'rgba(124, 58, 237, 0.3)' : 'rgba(255,255,255,0.05)',
              color: selected ? '#a78bfa' : '#9ca3af',
              fontSize: 12,
              fontFamily: 'Syne, sans-serif',
              fontWeight: 600,
              cursor: 'pointer',
              transition: 'all 0.15s',
            }}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}
