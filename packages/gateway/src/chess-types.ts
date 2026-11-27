import { z } from 'zod'

// ── Inbound chess WS messages (client → server) ───────────────────────────────

export const ChessMoveMsg = z.object({
  type:      z.literal('chess_move'),
  matchId:   z.string().uuid(),
  from:      z.string().regex(/^[a-h][1-8]$/),
  to:        z.string().regex(/^[a-h][1-8]$/),
  promotion: z.enum(['q', 'r', 'b', 'n']).optional(),
})

export const ChessResignMsg = z.object({
  type:    z.literal('chess_resign'),
  matchId: z.string().uuid(),
})

export const ChessDrawOfferMsg = z.object({
  type:    z.literal('chess_draw_offer'),
  matchId: z.string().uuid(),
})

export const ChessDrawAcceptMsg = z.object({
  type:    z.literal('chess_draw_accept'),
  matchId: z.string().uuid(),
})

export const ChessDrawDeclineMsg = z.object({
  type:    z.literal('chess_draw_decline'),
  matchId: z.string().uuid(),
})

export type ChessMoveMsg       = z.infer<typeof ChessMoveMsg>
export type ChessResignMsg     = z.infer<typeof ChessResignMsg>
export type ChessDrawOfferMsg  = z.infer<typeof ChessDrawOfferMsg>
export type ChessDrawAcceptMsg = z.infer<typeof ChessDrawAcceptMsg>
export type ChessDrawDeclineMsg = z.infer<typeof ChessDrawDeclineMsg>
