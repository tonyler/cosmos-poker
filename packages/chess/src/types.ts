export type ChessColor  = 'white' | 'black'
export type ChessResult = 'white' | 'black' | 'draw'
export type ChessStatus =
  | 'active'
  | 'checkmate'   // current-turn player is checkmated; the other colour won
  | 'stalemate'
  | 'draw'        // draw accepted, insufficient material, threefold repetition, 50-move
  | 'resigned'
  | 'timeout'

export interface ChessConfig {
  matchId:               string
  whiteUserId:           string
  blackUserId:           string
  botUserId?:            string
  timeControlInitialMs:  number
  timeControlIncrementMs: number
}

export interface ChessState {
  config:        ChessConfig
  fen:           string
  turn:          ChessColor
  status:        ChessStatus
  result:        ChessResult | null
  resultReason?: string
  clocks:        { white: number; black: number }
  lastMoveAt:    number | null  // timestamp at which the stored clocks were last accounted for
  moves:         Array<{ uci: string; san: string }>
  drawOfferedBy: ChessColor | null
}

export interface ChessClientView {
  matchId:       string
  fen:           string
  turn:          ChessColor
  status:        ChessStatus
  result:        ChessResult | null
  resultReason?: string
  clocks:        { white: number; black: number }
  color:         ChessColor
  drawOfferedBy: ChessColor | null
  moves:         Array<{ uci: string; san: string }>
  legalMoves:    string[]
  botMatch:      boolean
  inCheck:       boolean
}

export type MoveResult =
  | { ok: true;  state: ChessState }
  | { ok: false; reason: string }
