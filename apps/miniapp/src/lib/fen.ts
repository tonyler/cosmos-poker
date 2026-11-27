import type { ChessColor, ChessPieceType } from '../types/chess.js'

export interface FenPiece {
  type: ChessPieceType
  color: ChessColor
  square: string  // e.g. "e2"
}

const FILES = 'abcdefgh'

const PIECE_MAP: Record<string, ChessPieceType> = {
  p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king',
}

export function parseFen(fen: string): FenPiece[] {
  const rows = fen.split(' ')[0].split('/')
  const pieces: FenPiece[] = []

  for (let rankIdx = 0; rankIdx < rows.length; rankIdx++) {
    const rank = 8 - rankIdx
    let fileIdx = 0
    for (const ch of rows[rankIdx]) {
      if (/\d/.test(ch)) {
        fileIdx += parseInt(ch)
      } else {
        const color: ChessColor = ch === ch.toUpperCase() ? 'white' : 'black'
        const type = PIECE_MAP[ch.toLowerCase()]
        if (type) {
          pieces.push({ type, color, square: FILES[fileIdx] + rank })
        }
        fileIdx++
      }
    }
  }
  return pieces
}

/** Converts UCI move string to from/to squares, e.g. "e2e4" → ["e2","e4"] */
export function uciSquares(uci: string): [string, string] {
  return [uci.slice(0, 2), uci.slice(2, 4)]
}

/** Converts a square like "e4" to 0-indexed [fileIdx, rankIdx], rank from bottom for white */
export function squareToIndex(square: string): [number, number] {
  return [FILES.indexOf(square[0]), parseInt(square[1]) - 1]
}

/** Gets the board center in world coords: 4,0,4 */
export const BOARD_CENTER: [number, number, number] = [4, 0, 4]

/** Converts a square to 3D world position, flipped if viewing as black */
export function squareTo3D(square: string, myColor: ChessColor): [number, number, number] {
  const [fi, ri] = squareToIndex(square)
  if (myColor === 'white') {
    return [fi + 0.5, 0, 7 - ri + 0.5]
  } else {
    return [7 - fi + 0.5, 0, ri + 0.5]
  }
}
