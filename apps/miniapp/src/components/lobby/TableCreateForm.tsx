import type { ReactNode } from 'react'
import { T } from '../../lib/tokens.js'
import { Button, Field, card, inputStyle } from '../ui/kit.js'

const BUYIN_PRESETS = [
  { value: '0', label: 'Free' },
  { value: '0.01', label: '0.01' },
  { value: '0.1', label: '0.1' },
  { value: '1', label: '1 ATOM' },
]
const isZero = (atom: string) => /^0(?:\.0{1,6})?$/.test(atom.trim())

function BuyInPresets({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const trimmed = value.trim()
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
      {BUYIN_PRESETS.map((p) => {
        const active = trimmed === p.value || (p.value === '0' && isZero(trimmed))
        return (
          <button
            key={p.value}
            type="button"
            className="tactile-btn"
            onClick={() => onChange(p.value)}
            style={{
              minHeight: 32,
              padding: '0 10px',
              borderRadius: 8,
              border: `1px solid ${active ? (p.value === '0' ? 'rgba(52,211,153,0.45)' : T.borderBrass) : T.border}`,
              background: active ? (p.value === '0' ? T.bgGreen : T.bgAmber) : T.rowBg,
              color: active ? (p.value === '0' ? T.textGreen : T.textAmberBright) : T.textMuted,
              fontFamily: p.value === '0' ? T.sans : T.mono,
              fontVariantNumeric: 'tabular-nums',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            {p.label}
          </button>
        )
      })}
    </div>
  )
}

function AtomInput({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) {
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        aria-label={ariaLabel}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...inputStyle, paddingRight: 64 }}
      />
      <span style={{
        position: 'absolute',
        right: 12,
        fontFamily: T.mono,
        fontSize: 12,
        fontWeight: 600,
        color: T.textAmber,
        pointerEvents: 'none',
      }}>
        ATOM
      </span>
    </div>
  )
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        minHeight: 44,
        padding: '0 12px',
        borderRadius: 12,
        background: T.rowBg,
        border: `1px solid ${T.border}`,
        color: T.textSecondary,
        fontFamily: T.sans,
        fontSize: 14,
        fontWeight: 600,
        cursor: 'pointer',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      <span>{label}</span>
      <span style={{
        width: 42,
        height: 24,
        borderRadius: 999,
        padding: 2,
        background: checked ? T.purple : 'rgba(255,255,255,0.14)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        transition: 'background 0.15s ease',
      }}>
        <span style={{ width: 20, height: 20, borderRadius: '50%', background: T.textPrimary, boxShadow: '0 1px 4px rgba(0,0,0,0.4)' }} />
      </span>
    </button>
  )
}

export function BuyInField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Buy-in">
      <AtomInput ariaLabel="Buy-in in ATOM" value={value} onChange={onChange} />
      <BuyInPresets value={value} onChange={onChange} />
    </Field>
  )
}

export function TableCreateForm({ buyIn, setBuyIn, bot, loading, onCreate, children }: {
  buyIn: string
  setBuyIn: (value: string) => void
  bot: { label: string; checked: boolean; onChange: (value: boolean) => void }
  loading: boolean
  onCreate: (buyIn: string, addBot: boolean) => void
  children: ReactNode
}) {
  const free = isZero(buyIn)
  return (
    <div style={{ ...card, borderColor: 'rgba(245, 158, 11, 0.16)' }}>
      <div className="create-fields">
        <BuyInField value={buyIn} onChange={setBuyIn} />
        {children}
      </div>
      {free && <Toggle {...bot} />}
      <div className="menu-action">
        <Button disabled={loading} onClick={() => onCreate(buyIn.trim(), free && bot.checked)}>Create table</Button>
      </div>
    </div>
  )
}
