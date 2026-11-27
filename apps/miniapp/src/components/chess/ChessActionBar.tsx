import { T } from '../../lib/tokens.js'
import type { ChessClientView } from '../../types/chess.js'

interface Props {
  view: ChessClientView
  disabled: boolean
  onResign: () => void
  onOfferDraw: () => void
  onRespondDraw: (accept: boolean) => void
}

export function ChessActionBar({ view, disabled, onResign, onOfferDraw, onRespondDraw }: Props) {
  const drawOfferFromOpponent = view.drawOffer !== null && view.drawOffer !== view.myColor
  const drawOfferFromMe = view.drawOffer === view.myColor
  const isOver = view.status === 'finished'

  if (isOver) return null

  return (
    <div style={{
      display: 'flex',
      gap: 8,
      padding: '8px 12px',
      paddingBottom: 'max(8px, calc(env(safe-area-inset-bottom) + 4px))',
      background: T.glass,
      borderTop: `1px solid ${T.border}`,
      backdropFilter: 'blur(8px)',
    }}>
      {drawOfferFromOpponent ? (
        // Draw offer received
        <>
          <span style={{
            flex: 1,
            fontFamily: T.sans,
            fontSize: 13,
            fontWeight: 600,
            color: T.textSecondary,
            alignSelf: 'center',
          }}>
            Draw offered
          </span>
          <ActionButton disabled={disabled} onClick={() => onRespondDraw(true)} variant="primary">
            Accept
          </ActionButton>
          <ActionButton disabled={disabled} onClick={() => onRespondDraw(false)} variant="danger">
            Decline
          </ActionButton>
        </>
      ) : (
        <>
          <ActionButton disabled={disabled} onClick={onResign} variant="danger" style={{ flex: 1 }}>
            Resign
          </ActionButton>
          {!view.botMatch && <ActionButton
            onClick={onOfferDraw}
            variant="secondary"
            disabled={disabled || drawOfferFromMe}
            style={{ flex: 1 }}
          >
            {drawOfferFromMe ? 'Draw offered…' : 'Offer draw'}
          </ActionButton>}
        </>
      )}
    </div>
  )
}

interface BtnProps {
  onClick: () => void
  variant?: 'primary' | 'secondary' | 'danger'
  disabled?: boolean
  children: React.ReactNode
  style?: React.CSSProperties
}

function ActionButton({ onClick, variant = 'secondary', disabled, children, style }: BtnProps) {
  const bg = variant === 'danger'
    ? `linear-gradient(180deg, rgba(168,47,43,0.72) 0%, rgba(168,47,43,0.52) 100%)`
    : variant === 'primary'
      ? `linear-gradient(180deg, rgba(198,241,157,0.22) 0%, rgba(198,241,157,0.12) 100%)`
      : T.cardBg
  const borderColor = variant === 'danger' ? T.borderRed : variant === 'primary' ? T.borderStrong : T.border
  const color = variant === 'danger' ? T.textRed : variant === 'primary' ? T.textPrimary : T.textSecondary

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        minHeight: 44,
        padding: '0 16px',
        borderRadius: 12,
        border: `1px solid ${borderColor}`,
        borderBottom: `3px solid ${variant === 'danger' ? T.redEdge : variant === 'primary' ? T.purpleEdge : T.border}`,
        background: bg,
        color,
        fontFamily: T.sans,
        fontSize: 14,
        fontWeight: 700,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        WebkitTapHighlightColor: 'transparent',
        ...style,
      }}
    >
      {children}
    </button>
  )
}
