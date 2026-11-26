import { type ReactNode } from 'react'
import atomIcon from './cosmos-hub-atom.png'
import './deposit-button.css'

export function DepositButton({ children, onClick, disabled, compact = false }: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  compact?: boolean
}) {
  return (
    <button
      type="button"
      className={compact ? 'tactile-btn atom-deposit atom-deposit--compact' : 'tactile-btn atom-deposit'}
      onClick={onClick}
      disabled={disabled}
      aria-label={compact ? 'Deposit ATOM' : undefined}
    >
      {/* Token icon from cosmos/chain-registry, cosmoshub/images/atom.png. */}
      <img className="atom-deposit__mark" src={atomIcon} alt="" />
      <span>{children}</span>
      <span className="atom-deposit__arrow" aria-hidden="true">{compact ? '›' : '↓'}</span>
    </button>
  )
}
