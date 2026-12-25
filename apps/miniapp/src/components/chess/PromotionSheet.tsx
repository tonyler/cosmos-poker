import '../table/table3d.css'
import './chess.css'
import { Piece } from './Piece.js'
import type { ChessColor, ChessPieceType } from '../../types/chess.js'

const PROMOTIONS: Record<string, { type: ChessPieceType; name: string }> = {
  q: { type: 'queen', name: 'Queen' },
  r: { type: 'rook', name: 'Rook' },
  b: { type: 'bishop', name: 'Bishop' },
  n: { type: 'knight', name: 'Knight' },
}

export function PromotionSheet({ moves, color, onChoose, onBack }: { moves: string[]; color: ChessColor; onChoose: (move: string) => void; onBack: () => void }) {
  if (!moves.length) return null
  return (
    <div className="t3-sheet" role="group" aria-label="Choose promotion piece" style={{ zIndex: 5, maxHeight: '100%', overflowY: 'auto' }}>
      <div className="t3-rows">
        {moves.map((move) => (
          <button key={move} type="button" className="t3-row" onClick={() => onChoose(move)}>
            <span className="cb-side" aria-hidden><Piece type={PROMOTIONS[move[4]!]!.type} color={color} /></span>
            {PROMOTIONS[move[4]!]!.name}
          </button>
        ))}
        <button type="button" className="t3-row t3-fold" onClick={onBack}>Back</button>
      </div>
    </div>
  )
}
