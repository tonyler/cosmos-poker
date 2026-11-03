// The few building blocks every screen shares. Change a style here, not per screen.
import type { CSSProperties, ReactNode } from 'react'
import { T } from '../../lib/tokens.js'
import { formatAtom } from '../../lib/atoms.js'
import { AtomLogo } from './AtomLogo.js'

type Variant = 'primary' | 'secondary' | 'danger'

const VARIANT: Record<Variant, CSSProperties> = {
  primary: { background: T.purple, border: `1px solid ${T.purple}`, color: T.textPrimary },
  secondary: { background: 'transparent', border: `1px solid ${T.border}`, color: T.textMuted },
  danger: { background: 'transparent', border: `1px solid ${T.borderRed}`, color: T.textRed },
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
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      style={{
        ...VARIANT[variant],
        width: '100%',
        minHeight: 44,
        borderRadius: 12,
        padding: '0 16px',
        fontFamily: T.syne,
        fontSize: 14,
        fontWeight: 800,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        WebkitTapHighlightColor: 'transparent',
        ...style,
      }}
    >
      {children}
    </button>
  )
}

export const inputStyle: CSSProperties = {
  display: 'block', width: '100%', minWidth: 0, borderRadius: 10, border: `1px solid ${T.border}`,
  background: T.inputBg, color: T.textPrimary, fontFamily: T.mono, fontSize: 15, padding: '11px 12px',
  outline: 'none', colorScheme: 'dark',
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textMuted, minWidth: 0 }}>
      {label}
      {children}
    </label>
  )
}

export function Segmented<V extends string | number>({ options, value, onChange }: {
  options: { value: V; label: string }[]
  value: V
  onChange: (value: V) => void
}) {
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            style={{
              flex: 1, minHeight: 40, borderRadius: 10, cursor: 'pointer',
              border: `1px solid ${on ? T.purple : T.border}`,
              background: on ? T.bgPurple : 'transparent',
              color: on ? T.textPurple : T.textMuted,
              fontFamily: T.syne, fontSize: 13, fontWeight: 800,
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
  if (free && BigInt(uatom) === 0n) return <span style={{ fontFamily: T.syne, fontWeight: 800, fontSize: size, color: T.textGreen }}>Free</span>
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: T.mono, fontWeight: 500, fontSize: size, color: T.textAmber }}>
      <AtomLogo size={Math.round(size * 0.9)} style={{ color: T.textAmber }} />
      {formatAtom(uatom)}
    </span>
  )
}

export const card: CSSProperties = {
  background: T.cardBg, border: `1px solid ${T.border}`, borderRadius: 16, padding: 16,
  display: 'flex', flexDirection: 'column', gap: 12,
}

/** Full-height screen with an optional back button. */
export function Screen({ title, onBack, children }: { title?: ReactNode; onBack?: () => void; children: ReactNode }) {
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.base, overflow: 'hidden' }}>
      {(title || onBack) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '14px 12px 6px', flexShrink: 0 }}>
          {onBack && (
            <button aria-label="Back" onClick={onBack} style={{ width: 40, height: 40, border: 'none', background: 'none', color: T.textMuted, fontSize: 26, lineHeight: 1, cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>‹</button>
          )}
          <div style={{ fontFamily: T.syne, fontSize: 20, fontWeight: 800, color: T.textPrimary, paddingLeft: onBack ? 0 : 8 }}>{title}</div>
        </div>
      )}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px', paddingBottom: 'max(24px, calc(env(safe-area-inset-bottom) + 16px))', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {children}
      </div>
    </div>
  )
}
