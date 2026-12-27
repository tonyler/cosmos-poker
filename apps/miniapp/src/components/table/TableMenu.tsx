// The table's whole menu is one row across the top that opens into more rows.
// No floating icon buttons, no dialog on top of the game.
import { useState } from 'react'
import { BlindIndicator } from './BlindIndicator.js'
import { SoundSettings } from './SoundSettings.js'
import type { BlindLevel } from '../../types.js'
import './table3d.css'

interface TableMenuProps {
  myHandName?: string
  blindLevel: BlindLevel
  levelEndsAt: number
  /** Hidden when this device cannot draw the 3D table. */
  view3d: boolean | null
  onToggleView: () => void
  onLog: () => void
  onSoundPreferenceChange: () => void
  /** Missing when the player cannot call a vote to end. */
  onEndGame?: () => void
  endGameDisabled?: boolean
  /** Another sheet owns the screen: the menu stays shut. */
  locked?: boolean
  /** Lets the table close its own sheet first. */
  onOpen?: () => void
}

export function TableMenu({ myHandName, blindLevel, levelEndsAt, view3d, onToggleView, onLog, onSoundPreferenceChange, onEndGame, endGameDisabled, locked, onOpen }: TableMenuProps) {
  const [wanted, setOpen] = useState(false)
  const open = wanted && !locked
  if (wanted && locked) setOpen(false)
  const toggle = () => { if (!open) onOpen?.(); setOpen(!open) }
  const choose = (run: () => void) => () => { setOpen(false); run() }

  return (
    <div className="t3-menu" data-open={open} onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false) }}>
      <button type="button" className="t3-top" aria-label="Table menu" aria-expanded={open} disabled={locked} onClick={toggle}>
        <Icon path="M4 7h16M4 12h16M4 17h16" />
        <span className="t3-table-info">
          <BlindIndicator blindLevel={blindLevel} levelEndsAt={levelEndsAt} />
          {myHandName && <span className="t3-hand-name">Your hand · {myHandName}</span>}
        </span>
        <Icon path={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
      </button>
      <span className="t3-sr" role="status">{myHandName && `Your hand: ${myHandName}`}</span>
      {open && (
        <div className="t3-drop">
          {view3d !== null && (
            <button type="button" className="t3-item" data-testid="view-toggle" role="switch" aria-checked={view3d} onClick={choose(onToggleView)}>
              <Icon path="M12 3 3 7.5v9L12 21l9-4.5v-9zM3 7.5 12 12l9-4.5M12 12v9" />
              <span>3D table</span>
              <i className="t3-switch" />
            </button>
          )}
          <SoundSettings onChange={onSoundPreferenceChange} />
          <button type="button" className="t3-item" data-testid="log-button" onClick={choose(onLog)}>
            <Icon path="M5 6h14M5 12h10M5 18h12" />
            <span>Hand log</span>
          </button>
          {onEndGame && (
            <button type="button" className="t3-item t3-danger" data-testid="end-game-button" disabled={endGameDisabled} onClick={choose(onEndGame)}>
              <Icon path="M10 4H5v16h5M15 8l4 4-4 4M9 12h10" />
              <span>End game</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Icon({ path }: { path: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={path} />
    </svg>
  )
}
