import { Component, lazy, Suspense, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { parseFen } from '../../lib/fen.js'
import { T } from '../../lib/tokens.js'
import type { ChessClientView, MoveUCI } from '../../types/chess.js'

const Board3D = lazy(() => import('./Board3D.js').then(module => ({ default: module.Board3D })))

const PIECES = {
  white: { king: '♔', queen: '♕', rook: '♖', bishop: '♗', knight: '♘', pawn: '♙' },
  black: { king: '♚', queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟' },
}
const PROMOTIONS: Record<string, string> = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }

class BoardFallback extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

export function ChessBoard({ view, flat, onMove, disabled }: {
  view: ChessClientView
  flat: boolean
  onMove: (move: MoveUCI) => void
  disabled: boolean
}) {
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null)
  const [promotions, setPromotions] = useState<string[]>([])
  const pieces = useMemo(() => new Map(parseFen(view.fen).map(piece => [piece.square, piece])), [view.fen])

  useEffect(() => {
    setSelectedSquare(null)
    setPromotions([])
  }, [view.fen, view.status, disabled])

  const choose = (move: string) => {
    setSelectedSquare(null)
    setPromotions([])
    onMove(move)
  }

  const onSquareClick = (square: string) => {
    if (disabled || view.turn !== view.myColor || view.status !== 'playing') return
    const candidates = selectedSquare
      ? view.legalMoves.filter(move => move.startsWith(selectedSquare + square))
      : []
    if (candidates.length > 1) setPromotions(candidates)
    else if (candidates.length === 1) choose(candidates[0])
    else setSelectedSquare(view.legalMoves.some(move => move.startsWith(square)) ? square : null)
  }

  const files = view.myColor === 'white' ? 'abcdefgh' : 'hgfedcba'
  const ranks = view.myColor === 'white' ? '87654321' : '12345678'
  const flatBoard = (
    <div style={{ height: '100%', display: 'grid', placeItems: 'center', containerType: 'size' }}>
      <div role="group" aria-label="Chess board" style={{
        width: 'min(96cqw, 96cqh, 620px)', aspectRatio: '1',
        display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gridTemplateRows: 'repeat(8, 1fr)',
      }}>
        {Array.from(ranks).flatMap((rank, row) => Array.from(files, (file, col) => {
          const square = file + rank
          const piece = pieces.get(square)
          const isTarget = !!selectedSquare && view.legalMoves.some(move => move.startsWith(selectedSquare + square))
          const isLast = view.lastMove?.slice(0, 2) === square || view.lastMove?.slice(2, 4) === square
          const isCheck = view.inCheck && piece?.type === 'king' && piece.color === view.turn
          const isSelected = selectedSquare === square
          return (
            <button key={square} type="button" disabled={disabled} aria-pressed={isSelected}
              aria-label={piece ? `${square} ${piece.color} ${piece.type}` : square}
              onClick={() => onSquareClick(square)}
              style={{
                border: 0, padding: 0, minWidth: 0, minHeight: 0, position: 'relative', lineHeight: 1,
                fontSize: 'clamp(16px, min(9cqw, 9cqh), 54px)', color: '#211409',
                background: isCheck ? '#ed9286' : isSelected ? '#f9d583' : isLast ? '#c6bc74'
                  : (row + col) % 2 === 0 ? '#ead4ad' : '#aa7953',
                boxShadow: isTarget ? 'inset 0 0 0 3px #45653e' : undefined,
              }}>
              {piece && PIECES[piece.color][piece.type]}
            </button>
          )
        }))}
      </div>
    </div>
  )

  return (
    <>
      {flat ? flatBoard : (
        <BoardFallback fallback={flatBoard}>
          <Suspense fallback={flatBoard}>
            <Board3D view={view} selectedSquare={selectedSquare} onSquareClick={onSquareClick} fallback={flatBoard} />
          </Suspense>
        </BoardFallback>
      )}
      {promotions.length > 0 && (
        <div role="group" aria-label="Choose promotion" style={{
          position: 'absolute', inset: 'auto 8px 8px', padding: 12, background: T.cardBg,
          border: `1px solid ${T.border}`, borderRadius: 12, display: 'flex', flexWrap: 'wrap', gap: 8,
        }}>
          {promotions.map(move => (
            <button key={move} type="button" onClick={() => choose(move)}>{PROMOTIONS[move[4]]}</button>
          ))}
          <button type="button" onClick={() => setPromotions([])}>Cancel</button>
        </div>
      )}
    </>
  )
}
