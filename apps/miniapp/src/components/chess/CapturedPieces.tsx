import { useMemo } from 'react'
import { parseFen } from '../../lib/fen.js'
import './chess.css'
import { Piece } from './Piece.js'
import type { ChessClientView, ChessColor, ChessPieceType } from '../../types/chess.js'

const PIECE_VALUES: Record<ChessPieceType, number> = {
  pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0,
}

const STARTING_COUNTS: Record<ChessPieceType, number> = {
  pawn: 8, rook: 2, knight: 2, bishop: 2, queen: 1, king: 1,
}

function countPieces(fen: string, color: ChessColor): Record<ChessPieceType, number> {
  const pieces = parseFen(fen)
  const counts: Record<ChessPieceType, number> = { pawn: 0, rook: 0, knight: 0, bishop: 0, queen: 0, king: 0 }
  for (const p of pieces) {
    if (p.color === color) counts[p.type]++
  }
  return counts
}

interface Props {
  view: ChessClientView
  side: ChessColor  // which side's captures to show (the side that captured)
}

export function CapturedPieces({ view, side }: Props) {
  const captured = useMemo(() => {
    const opponent: ChessColor = side === 'white' ? 'black' : 'white'
    const onBoard = countPieces(view.fen, opponent)
    const result: { type: ChessPieceType; count: number }[] = []
    for (const [type, start] of Object.entries(STARTING_COUNTS) as [ChessPieceType, number][]) {
      if (type === 'king') continue
      const diff = start - onBoard[type]
      if (diff > 0) result.push({ type, count: diff })
    }
    return result
  }, [view.fen, side])

  const advantage = useMemo(() => {
    const myPieces = countPieces(view.fen, side)
    const oppPieces = countPieces(view.fen, side === 'white' ? 'black' : 'white')
    let adv = 0
    for (const [type, val] of Object.entries(PIECE_VALUES) as [ChessPieceType, number][]) {
      adv += (myPieces[type] - oppPieces[type]) * val
    }
    return adv
  }, [view.fen, side])

  if (captured.length === 0 && advantage <= 0) return null

  return (
    <div className="cb-taken">
      {captured.flatMap(({ type, count }) => Array.from({ length: count }, (_, i) => (
        <span key={type + i}><Piece type={type} color={side === 'white' ? 'black' : 'white'} /></span>
      )))}
      {advantage > 0 && <b>+{advantage}</b>}
    </div>
  )
}
