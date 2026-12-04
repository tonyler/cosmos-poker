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

export const ClientMessage = z.discriminatedUnion('type', [
  AuthMsg, ActionMsg, ResumeMsg, PingMsg, BackMsg,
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

export type ServerMessage = StateMsg | RejectedMsg | RoomUnavailableMsg | FinishedMsg | CancelledMsg | ReadyMsg | PongMsg | EventMsg

// ── SNG service interface (injected; implementation lives in @poker/sng when built) ──

export interface SngService {
  markEliminated(sngId: string, userId: string, place: number): Promise<void>
  recordResults(sngId: string, placements: { userId: string; place: number }[]): Promise<void>
  cancelSng(sngId: string, reason: string): Promise<void>
  completeRoom(tableId: string): Promise<void>
  failRoom(tableId: string): Promise<void>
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
