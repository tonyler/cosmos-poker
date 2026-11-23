// The few building blocks every screen shares. Change a style here, not per screen.
import type { CSSProperties, ReactNode } from 'react'
import { T } from '../../lib/tokens.js'
import { formatAtom } from '../../lib/atoms.js'
import { AtomLogo } from './AtomLogo.js'
import { useBackButton } from '../../lib/telegram.js'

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
        fontFamily: T.ui,
        fontSize: 14,
        fontWeight: 700,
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
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontFamily: T.ui, fontSize: 13, fontWeight: 700, color: T.textMuted, minWidth: 0 }}>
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
              fontFamily: T.ui, fontSize: 13, fontWeight: 700,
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
  if (free && BigInt(uatom) === 0n) return <span style={{ fontFamily: T.ui, fontWeight: 700, fontSize: size, color: T.textGreen }}>Free</span>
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

/** Full-height screen: a title row (with a back button outside Telegram,
 * whose own back button is used inside it, and optional actions on the right)
 * over a scrolling body. */
export function Screen({ title, onBack, actions, children }: { title?: ReactNode; onBack?: () => void; actions?: ReactNode; children: ReactNode }) {
  const nativeBack = useBackButton(onBack)
  const ownBack = onBack && !nativeBack
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.base, overflow: 'hidden' }}>
      {(title || ownBack || actions) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, minHeight: 60, padding: '8px 16px 4px', paddingLeft: ownBack ? 8 : 20, flexShrink: 0 }}>
          {ownBack && (
            <button aria-label="Back" onClick={onBack} style={{ width: 40, height: 40, border: 'none', background: 'none', color: T.textMuted, fontSize: 28, lineHeight: 1, cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}>‹</button>
          )}
          <div style={{ flex: 1, minWidth: 0, fontFamily: T.display, fontSize: 20, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.01em' }}>{title}</div>
          {actions && <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>{actions}</div>}
        </div>
      )}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {children}
      </div>
    </div>
  )
}

/** A round icon button for a header. */
export function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button aria-label={label} title={label} onClick={onClick} style={{ width: 40, height: 40, borderRadius: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', background: T.bgPurple, border: `1px solid ${T.border}`, color: T.textPurple, cursor: 'pointer', WebkitTapHighlightColor: 'transparent', padding: 0 }}>
      {children}
    </button>
  )
}

/** A centred empty state: the one thing to do next. */
export function Empty({ action, onAction }: { action: string; onAction: () => void }) {
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingBottom: 48 }}>
      <div style={{ display: 'flex', width: '100%', maxWidth: 240 }}><Button variant="secondary" onClick={onAction}>{action}</Button></div>
    </div>
  )
}
