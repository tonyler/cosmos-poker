export type ChessColor = 'white' | 'black'
export type ChessPieceType = 'pawn' | 'rook' | 'knight' | 'bishop' | 'queen' | 'king'
export type MoveUCI = string  // e.g. "e2e4", "e7e8q" (promotion)

export interface ChessClientView {
  matchId: string
  fen: string
  botMatch?: boolean
  myColor: ChessColor
  turn: ChessColor
  whiteTimeMs: number
  blackTimeMs: number
  legalMoves: MoveUCI[]
  lastMove: MoveUCI | null
  inCheck: boolean
  status: 'playing' | 'finished'
  result: ChessColor | 'draw' | null
  resultReason: string | null
  drawOffer: ChessColor | null
}

export interface ChessWireView {
  matchId: string
  fen: string
  botMatch?: boolean
  color: ChessColor
  turn: ChessColor
  status: 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'timeout'
  result: ChessColor | 'draw' | null
  resultReason?: string
  clocks: Record<ChessColor, number>
  drawOfferedBy: ChessColor | null
  inCheck: boolean
  moves: { uci: MoveUCI; san: string }[]
  legalMoves: MoveUCI[]
}

export interface ChessMatchInfo {
  id: string
  status: 'open' | 'running' | 'finished' | 'cancelled'
  roomStatus?: 'running' | 'finished' | 'needs_review' | 'cancelled'
  finishedAt: string | null
  creatorId: string
  joinerId: string | null
  whiteUserId: string | null
  blackUserId: string | null
  timeControl: { initialTimeMs: number; incrementMs: number }
  buyInUatom: string
  feeUatom: string
  prizePoolUatom: string
  result: ChessColor | 'draw' | null
  resultReason: string | null
  playerNames?: Record<string, string>
}
