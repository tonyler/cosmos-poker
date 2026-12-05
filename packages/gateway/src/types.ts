import { z } from 'zod'
import {
  ChessMoveMsg, ChessResignMsg, ChessDrawOfferMsg, ChessDrawAcceptMsg, ChessDrawDeclineMsg,
} from './chess-types.js'

// ── Inbound (client → server) ────────────────────────────────────────────────

const AuthMsg = z.object({ type: z.literal('auth'), token: z.string() })
const ActionMsg = z.object({
  type: z.literal('action'),
  tableId: z.string(),
  seq: z.number().int(),
  action: z.enum(['fold', 'check', 'call', 'bet', 'raise', 'allin']),
  amount: z.number().int().positive().optional(),
})
// Snapshot synchronization: the gateway always returns the current complete
// view, rather than replaying a potentially incomplete event stream.
const ResumeMsg = z.object({ type: z.literal('resume'), tableId: z.string() })
const PingMsg = z.object({ type: z.literal('ping') })
/** "I'm back" after sitting out. */
const BackMsg = z.object({ type: z.literal('back'), tableId: z.string() })
/** Propose ending the game early — split pot by chip stacks. */
const VoteEndProposeMsg = z.object({ type: z.literal('vote_end_propose'), tableId: z.string() })
/** Accept or decline an active end-game vote. */
const VoteEndRespondMsg = z.object({ type: z.literal('vote_end_respond'), tableId: z.string(), accept: z.boolean() })

export const ClientMessage = z.discriminatedUnion('type', [
  AuthMsg, ActionMsg, ResumeMsg, PingMsg, BackMsg,
  VoteEndProposeMsg, VoteEndRespondMsg,
  // Chess messages
  ChessMoveMsg, ChessResignMsg, ChessDrawOfferMsg, ChessDrawAcceptMsg, ChessDrawDeclineMsg,
])
export type ClientMessage = z.infer<typeof ClientMessage>

// ── Outbound (server → client) ───────────────────────────────────────────────

// These are plain interfaces — no need for zod on outbound
export interface StateMsg {
  type: 'state'
  tableId: string
  seq: number
  view: unknown  // ClientView from @poker/table — opaque to gateway
}

export interface RejectedMsg {
  type: 'rejected'
  reason: string
}

/** The requested table is no longer available in this gateway process. */
export interface RoomUnavailableMsg {
  type: 'room_unavailable'
  tableId: string
  reason: 'not_found' | 'not_seated'
}

/** The game was cancelled and everyone's buy-in refunded. */
export interface CancelledMsg {
  type: 'cancelled'
  tableId: string
}

export interface FinishedMsg {
  type: 'finished'
  tableId: string
  placements: { userId: string; place: number }[]
}

export interface ReadyMsg {
  type: 'ready'
  tables: string[]  // tableIds the user is seated at
  names: Record<string, { firstName: string | null; username: string | null }>  // userId → display name
}

export interface PongMsg {
  type: 'pong'
}

export interface EventMsg {
  type: 'event'
  tableId: string
  seq: number           // event.seq — matches GameEvent.seq
  event: unknown        // GameEvent (potentially redacted per-recipient)
}

/** Broadcast when a player proposes ending the game early. */
export interface VoteEndProposedMsg {
  type: 'vote_end_proposed'
  tableId: string
  proposerId: string
  /** Each active player's projected payout if vote passes. */
  payoutPreview: { userId: string; chips: number; payoutUatom: string }[]
}

/** Broadcast when the vote resolves (all accept or someone declines). */
export interface VoteEndResolvedMsg {
  type: 'vote_end_resolved'
  tableId: string
  accepted: boolean
  declinedBy?: string
}

export type ServerMessage = StateMsg | RejectedMsg | RoomUnavailableMsg | FinishedMsg | CancelledMsg | ReadyMsg | PongMsg | EventMsg | VoteEndProposedMsg | VoteEndResolvedMsg

// ── SNG service interface (injected; implementation lives in @poker/sng when built) ──

export interface SngService {
  markEliminated(sngId: string, userId: string, place: number): Promise<void>
  recordResults(sngId: string, placements: { userId: string; place: number }[]): Promise<void>
  cancelSng(sngId: string, reason: string): Promise<void>
  completeRoom(tableId: string): Promise<void>
  failRoom(tableId: string): Promise<void>
  /** Settle early: split prize pool proportional to chip stacks. */
  recordEarlyEnd(sngId: string, chipStacks: { userId: string; chips: number }[]): Promise<void>
  /** Trigger on-chain payouts to winners. Called after recordResults. No-op for free games. */
  triggerAutoPayouts?(sngId: string): Promise<void>
}

// ── Chess match service interface (injected; implementation in @poker/chess-match) ──

export type { ChessMatchService } from '@poker/chess-match'

// ── Logger interface ──────────────────────────────────────────────────────────

export interface Logger {
  info(obj: object, msg?: string): void
  warn(obj: object, msg?: string): void
  error(obj: object, msg?: string): void
}

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}
