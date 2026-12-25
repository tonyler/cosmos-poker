import type { ChessClientView } from '../../types/chess.js'
import '../table/table3d.css'

interface Props {
  view: ChessClientView
  disabled: boolean
  onResign: () => void
  onOfferDraw: () => void
  onRespondDraw: (accept: boolean) => void
}

export function ChessActionBar({ view, disabled, onResign, onOfferDraw, onRespondDraw }: Props) {
  if (view.status === 'finished') return null
  const drawOfferFromOpponent = view.drawOffer !== null && view.drawOffer !== view.myColor
  const drawOfferFromMe = view.drawOffer === view.myColor
  const row = (tone: string, label: string, onClick: () => void, off = disabled) => (
    <button type="button" className={`t3-row ${tone}`} disabled={off} onClick={onClick}>{label}</button>
  )

  return (
    <div className="t3-rows">
      {drawOfferFromOpponent ? (
        <>
          {row('t3-check', 'Accept draw', () => onRespondDraw(true))}
          {row('t3-fold', 'Decline draw', () => onRespondDraw(false))}
        </>
      ) : (
        <>
          {!view.botMatch && row('', drawOfferFromMe ? '½ Draw offered' : '½ Offer draw', onOfferDraw, disabled || drawOfferFromMe)}
          {row('t3-fold', '⚑ Resign', onResign)}
        </>
      )}
    </div>
  )
}
