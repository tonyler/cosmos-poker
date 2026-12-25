import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChessBoard } from '../src/components/chess/ChessBoard.js'
import { Piece } from '../src/components/chess/Piece.js'
import type { ChessClientView, ChessPieceType } from '../src/types/chess.js'

afterEach(cleanup)

const view = (patch: Partial<ChessClientView>) => ({
  matchId: 'm', fen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', myColor: 'white', turn: 'white',
  status: 'playing', legalMoves: ['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n'], lastMove: null, inCheck: false,
  ...patch,
}) as ChessClientView

it('draws a distinct piece for every type and colour', () => {
  const types: ChessPieceType[] = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king']
  const drawn = new Set<string>()
  for (const color of ['white', 'black'] as const) {
    for (const type of types) {
      const { container, unmount } = render(<Piece type={type} color={color} />)
      drawn.add(container.innerHTML.replace(/metal-\w+/g, 'metal'))
      unmount()
    }
  }
  expect(drawn.size).toBe(12)
})

it('selects a pawn and lets the player pick what it becomes', () => {
  const onMove = vi.fn()
  render(<ChessBoard view={view({})} onMove={onMove} disabled={false} />)
  expect(screen.getByRole('group', { name: 'Chess board' }).children).toHaveLength(64)

  const pawn = screen.getByRole('button', { name: 'a7 white pawn' })
  fireEvent.click(pawn)
  expect(pawn).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'a8' }))
  fireEvent.click(screen.getByRole('button', { name: 'Knight' }))

  expect(onMove).toHaveBeenCalledWith('a7a8n')
})

it('ignores taps while it is the other side\'s turn', () => {
  const onMove = vi.fn()
  render(<ChessBoard view={view({ turn: 'black' })} onMove={onMove} disabled={false} />)
  const pawn = screen.getByRole('button', { name: 'a7 white pawn' })
  fireEvent.click(pawn)
  expect(pawn).toHaveAttribute('aria-pressed', 'false')
  expect(onMove).not.toHaveBeenCalled()
})
