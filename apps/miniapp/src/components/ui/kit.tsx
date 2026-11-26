// Shared building blocks — Midnight Felt tactile components.
import type { CSSProperties, ReactNode } from 'react'
import { T } from '../../lib/tokens.js'
import { formatAtom } from '../../lib/atoms.js'
import { AtomLogo } from './AtomLogo.js'

type Variant = 'primary' | 'secondary' | 'danger'

const VARIANT: Record<Variant, CSSProperties> = {
  primary: {
    background: `linear-gradient(180deg, #8b5cf6 0%, ${T.purple} 100%)`,
    border: 'none',
    borderBottom: `3px solid ${T.purpleEdge}`,
    boxShadow: `inset 0 1px 0 ${T.highlightEdge}, 0 4px 14px rgba(124, 58, 237, 0.28)`,
    color: T.textPrimary,
  },
  secondary: {
    background: T.rowBg,
    border: `1px solid ${T.border}`,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.06)`,
    color: T.textSecondary,
  },
  danger: {
    background: T.bgRed,
    border: `1px solid ${T.borderRed}`,
    color: T.textRed,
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
        width: '100%',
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

export function Segmented<V extends string | number>({ options, value, onChange, mono = false }: {
  options: { value: V; label: string }[]
  value: V
  onChange: (value: V) => void
  mono?: boolean
}) {
  return (
    <div style={{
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
            className="menu-tab"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            style={{
              flex: 1,
              minHeight: 44,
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
      background: `radial-gradient(ellipse at 50% -10%, rgba(22, 97, 77, 0.34) 0%, ${T.base} 56%)`,
      overflow: 'hidden',
    }}>
      {(title || onBack || right) && (
        <div style={{
          borderBottom: `1px solid ${T.borderRow}`,
          flexShrink: 0,
        }}>
          <div
            className="screen-shell"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingTop: 'max(14px, env(safe-area-inset-top))',
              paddingBottom: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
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
                fontWeight: 800,
                color: T.textPrimary,
                letterSpacing: '-0.02em',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {title}
              </div>
            </div>
            {right}
          </div>
        </div>
      )}
      <div
        className="menu-scroll"
        style={{
          flex: 1,
          overflowY: 'auto',
        }}
      >
        <div className="screen-shell screen-body-inner">
          {children}
        </div>
      </div>
    </div>
  )
}
