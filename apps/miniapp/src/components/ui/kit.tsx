// Shared building blocks — Emerald Felt & Gold poker room components.
import type { CSSProperties, ReactNode } from 'react'
import { T } from '../../lib/tokens.js'
import { formatAtom } from '../../lib/atoms.js'
import { AtomLogo } from './AtomLogo.js'

type Variant = 'primary' | 'secondary' | 'danger'

const VARIANT: Record<Variant, CSSProperties> = {
  primary: {
    background: `linear-gradient(180deg, #f5d030 0%, ${T.purple} 100%)`,
    border: 'none',
    borderBottom: `3px solid ${T.purpleEdge}`,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.44), 0 4px 20px rgba(0, 0, 0, 0.45)`,
    color: '#1a0800',
  },
  secondary: {
    background: 'linear-gradient(180deg, rgba(180,160,255,0.14) 0%, rgba(180,160,255,0.06) 100%)',
    border: 'none',
    borderBottom: `3px solid rgba(10, 8, 24, 0.90)`,
    boxShadow: `inset 0 1px 0 rgba(255,240,220,0.12), 0 4px 14px rgba(0, 0, 0, 0.38)`,
    color: T.textPrimary,
  },
  danger: {
    background: `linear-gradient(180deg, #d45c5e 0%, ${T.red} 100%)`,
    border: 'none',
    borderBottom: `3px solid ${T.redEdge}`,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.28), 0 4px 14px rgba(0, 0, 0, 0.28)`,
    color: '#fff0f0',
  },
}

export function Button({ variant = 'primary', disabled, onClick, children, style, testId }: {
  variant?: Variant
  disabled?: boolean
  onClick?: () => void
  children: ReactNode
  style?: CSSProperties
  testId?: string
}) {
  return (
    <button
      className="tactile-btn"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      style={{
        ...VARIANT[variant],
        width: 'var(--menu-button-width, 100%)',
        minHeight: 44,
        borderRadius: 12,
        padding: '0 16px',
        fontFamily: T.sans,
        fontSize: 14,
        fontWeight: 700,
        letterSpacing: '-0.01em',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.42 : 1,
        WebkitTapHighlightColor: 'transparent',
        ...style,
      }}
    >
      {children}
    </button>
  )
}

export const inputStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  minWidth: 0,
  minHeight: 44,
  borderRadius: 12,
  border: `1px solid ${T.border}`,
  background: T.inputBg,
  color: T.textPrimary,
  fontFamily: T.mono,
  fontVariantNumeric: 'tabular-nums',
  fontSize: 15,
  padding: '10px 12px',
  outline: 'none',
  colorScheme: 'dark',
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontFamily: T.sans, fontSize: 13, fontWeight: 600, color: T.textMuted, minWidth: 0 }}>
      {label}
      {children}
    </label>
  )
}

export function Segmented<V extends string | number>({ options, value, onChange, mono = false, label }: {
  options: { value: V; label: string }[]
  value: V
  onChange: (value: V) => void
  mono?: boolean
  label?: string
}) {
  return (
    <div role={label ? 'group' : undefined} aria-label={label} style={{
      display: 'flex',
      gap: 4,
      padding: 4,
      borderRadius: 14,
      background: T.rowBg,
      border: `1px solid ${T.border}`,
    }}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            style={{
              flex: 1,
              minHeight: 38,
              borderRadius: 10,
              cursor: 'pointer',
              border: on ? `1px solid ${T.borderStrong}` : '1px solid transparent',
              background: on ? T.bgPurple : 'transparent',
              color: on ? T.textPrimary : T.textMuted,
              fontFamily: mono ? T.mono : T.sans,
              fontVariantNumeric: mono ? 'tabular-nums' : undefined,
              fontSize: 13,
              fontWeight: 700,
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** A buy-in or balance: "Free" for zero, otherwise the atom mark and amount. */
export function Atom({ uatom, size = 16, free = true }: { uatom: string; size?: number; free?: boolean }) {
  if (free && BigInt(uatom) === 0n) {
    return (
      <span style={{ fontFamily: T.sans, fontWeight: 700, fontSize: size, color: T.textGreen, letterSpacing: '-0.01em' }}>
        Free
      </span>
    )
  }
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      fontFamily: T.mono,
      fontVariantNumeric: 'tabular-nums',
      fontWeight: 500,
      fontSize: size,
      color: T.textAmberBright,
    }}>
      <AtomLogo size={Math.round(size * 0.9)} style={{ color: T.textAmber }} />
      {formatAtom(uatom)}
    </span>
  )
}

export const card: CSSProperties = {
  background: T.cardBg,
  border: `1px solid ${T.border}`,
  boxShadow: `inset 0 1px 0 ${T.highlightEdge}, ${T.shadowCard}`,
  borderRadius: 16,
  padding: 16,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

/** Full-height room-lit screen with an optional 44x44 back button and safe areas. */
export function Screen({ title, onBack, right, children }: {
  title?: ReactNode
  onBack?: () => void
  right?: ReactNode
  children: ReactNode
}) {
  return (
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: `radial-gradient(ellipse 90% 44% at 50% -10%, rgba(140, 100, 255, 0.18) 0%, ${T.base} 56%, ${T.roomVoid} 100%)`,
      overflow: 'hidden',
    }}>
      {(title || onBack || right) && (
        <div className="menu-measure" style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingTop: 'max(14px, env(safe-area-inset-top))',
          paddingLeft: 12,
          paddingRight: 16,
          paddingBottom: 8,
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {onBack && (
              <button
                aria-label="Back"
                onClick={onBack}
                className="tactile-btn"
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  border: `1px solid ${T.border}`,
                  background: T.rowBg,
                  color: T.textPrimary,
                  fontSize: 24,
                  lineHeight: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                ‹
              </button>
            )}
            <div style={{
              fontFamily: T.syne,
              fontSize: 20,
              fontWeight: 700,
              color: T.textPrimary,
              paddingLeft: 4,
              letterSpacing: '-0.025em',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
              {title}
            </div>
          </div>
          {right}
        </div>
      )}
      <div className="menu-measure" style={{
        flex: 1,
        overflowY: 'auto',
        padding: '10px 16px',
        paddingBottom: 'max(24px, calc(env(safe-area-inset-bottom) + 16px))',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}>
        {children}
      </div>
    </div>
  )
}
