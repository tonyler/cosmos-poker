import type { ReactNode } from 'react'
import { Icon, type IconName } from './icons.js'
import './lounge.css'

export type Color = 'sun' | 'mint' | 'coral' | 'violet'

/** The coloured tile that says what a row is, before any word is read. */
export function Tile({ icon, color = 'violet' }: { icon: IconName; color?: Color }) {
  return <span className={`lg-tile lg-tile--${color}`}><Icon name={icon} /></span>
}

/** The one control of the lounge: a full-width row, clickable edge to edge. */
export function Row({ title, info, lead, end, onClick, disabled, tone, label, pressed }: {
  title: ReactNode
  /** Small pictures that belong to the title, on the same line. */
  info?: ReactNode
  lead?: ReactNode
  /** At the right edge; an arrow follows it while the row can be used. */
  end?: ReactNode
  onClick?: () => void
  disabled?: boolean
  tone?: 'main' | 'danger' | 'back' | 'wait'
  label?: string
  pressed?: boolean
}) {
  return (
    <button
      type="button"
      className={tone ? `lg-row lg-row--${tone}` : 'lg-row'}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
    >
      {lead && <span className="lg-row-lead" aria-hidden>{lead}</span>}
      <span className="lg-row-title">{title}</span>
      {info && <span className="lg-row-info">{info}</span>}
      <span className="lg-row-end">
        {end}
        {!disabled && pressed === undefined && tone !== 'back' && <i aria-hidden>›</i>}
      </span>
    </button>
  )
}

/** A setting with a few values: every tap on the row moves to the next one. */
export function PickRow<V extends string | number>({ label, lead, options, value, onChange }: {
  label: string
  lead?: ReactNode
  options: { value: V; label: string }[]
  value: V
  onChange: (value: V) => void
}) {
  const at = options.findIndex((o) => o.value === value)
  const next = options[(at + 1) % options.length]
  return (
    <button
      type="button"
      className="lg-row"
      aria-label={`${label}: ${options[at]?.label ?? value}. Change to ${next.label}`}
      onClick={() => onChange(next.value)}
    >
      {lead && <span className="lg-row-lead" aria-hidden>{lead}</span>}
      <span className="lg-row-title">{label}</span>
      <span className="lg-pick" aria-hidden>
        {options.map((o) => <span key={String(o.value)} data-on={o.value === value || undefined}>{o.label}</span>)}
      </span>
    </button>
  )
}

/** Stands where the tapped row was while Keplr signs and the chain confirms. */
export function PayingRow() {
  return (
    <div className="lg-row lg-row--paying" role="status">
      <span className="lg-row-lead"><span className="lg-spinner" aria-hidden /></span>
      <strong className="lg-row-title">Waiting for Keplr…</strong>
    </div>
  )
}

/** The headline that sits over the 3D table; its last word gets the colour. */
export function Hero({ title }: { title?: string }) {
  const cut = title ? title.lastIndexOf(' ') : -1
  return (
    <section className="lg-hero" aria-hidden={title ? undefined : true}>
      {title && <h1>{title.slice(0, cut + 1)}<em>{title.slice(cut + 1)}</em></h1>}
    </section>
  )
}

export function BackHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <header className="lg-head lg-head--back">
      <button type="button" className="lg-row" aria-label="Back" onClick={onBack}>
        <span className="lg-row-lead" aria-hidden><Tile icon="back" /></span>
        <span className="lg-row-title">{title}</span>
      </button>
    </header>
  )
}
