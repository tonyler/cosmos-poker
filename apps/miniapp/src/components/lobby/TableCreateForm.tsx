import type { ReactNode } from 'react'
import { getCoinDenom } from '../../lib/network.js'
import { PayingRow, PickRow, Row, Tile } from '../../lounge/ui.js'
import { Icon } from '../../lounge/icons.js'

const getBuyInPresets = () => [
  { value: '0', label: 'Free' },
  { value: '0.01', label: '0.01' },
  { value: '0.1', label: '0.1' },
  { value: '1', label: '1' },
]
const isZero = (atom: string) => /^0(?:\.0{1,6})?$/.test(atom.trim())

function BuyInRows({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const trimmed = value.trim()
  return (
    <>
      <label className="lg-row lg-row--field">
        <span className="lg-row-lead" aria-hidden><Tile icon="coin" color="coral" /></span>
        <span className="lg-row-title">Buy-in</span>
        <input
          aria-label={`Buy-in in ${getCoinDenom()}`}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <small>{getCoinDenom()}</small>
      </label>
      <PickRow label="Preset" lead={<Tile icon="diamond" color="coral" />} options={getBuyInPresets()} value={isZero(trimmed) ? '0' : trimmed} onChange={onChange} />
    </>
  )
}

export function TableCreateForm({ noun = 'table', paidOpen, buyIn, setBuyIn, bot, loading, paying, onCreate, children }: {
  noun?: 'table' | 'match'
  /** Custodial transfers are on: paid tables can be opened. */
  paidOpen: boolean
  buyIn: string
  setBuyIn: (value: string) => void
  bot: { label: string; checked: boolean; onChange: (value: boolean) => void }
  loading: boolean
  paying: boolean
  onCreate: (buyIn: string, addBot: boolean) => void
  children: ReactNode
}) {
  const free = !paidOpen || isZero(buyIn)
  return (
    <>
      {paidOpen
        ? <BuyInRows value={buyIn} onChange={setBuyIn} />
        : <Row
            disabled lead={<Tile icon="coin" color="mint" />} title="Buy-in"
            info={<span className="lg-chip">Free</span>}
            end={<><Icon name="lock" size={18} /><span className="lg-sr">{`Paid ${noun === 'match' ? 'matches' : 'tables'} are not open yet`}</span></>}
          />}
      {children}
      {free && (
        <button type="button" className="lg-row lg-switch" role="switch" aria-checked={bot.checked} onClick={() => bot.onChange(!bot.checked)}>
          <span className="lg-row-lead" aria-hidden><Tile icon="bot" /></span>
          <span className="lg-row-title">{bot.label}</span>
          <i aria-hidden />
        </button>
      )}
      {paying
        ? <PayingRow />
        : <Row tone="main" lead={<Tile icon="check" color="sun" />} title={`Create ${noun}`} disabled={loading} onClick={() => onCreate(paidOpen ? buyIn.trim() : '0', free && bot.checked)} />}
    </>
  )
}
