import { z } from 'zod'

// ── Inbound (client → server) ────────────────────────────────────────────────

export const AuthMsg = z.object({ type: z.literal('auth'), token: z.string() })
export const ActionMsg = z.object({
  type: z.literal('action'),
  tableId: z.string(),
  seq: z.number().int(),
  action: z.enum(['fold', 'check', 'call', 'bet', 'raise', 'allin']),
  amount: z.number().int().positive().optional(),
})
// Snapshot synchronization: the gateway always returns the current complete
// view, rather than replaying a potentially incomplete event stream.
export const ResumeMsg = z.object({ type: z.literal('resume'), tableId: z.string() })
export const PingMsg = z.object({ type: z.literal('ping') })

export const ClientMessage = z.discriminatedUnion('type', [AuthMsg, ActionMsg, ResumeMsg, PingMsg])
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

export type ServerMessage = StateMsg | RejectedMsg | RoomUnavailableMsg | FinishedMsg | ReadyMsg | PongMsg | EventMsg

// ── SNG service interface (injected; implementation lives in @poker/sng when built) ──

export interface SngService {
  markEliminated(sngId: string, userId: string, place: number): Promise<void>
  recordResults(sngId: string, placements: { userId: string; place: number }[]): Promise<void>
  cancelSng(sngId: string, reason: string): Promise<void>
  completeRoom(tableId: string): Promise<void>
  failRoom(tableId: string): Promise<void>
}

// ── Tournament hooks (injected into Room when running in MTT mode) ────────────

export interface TournamentHooks {
  /** Called for each eliminated player; replaces sngService.markEliminated. */
  onElimination(userId: string, tableId: string): Promise<void>
  /** Called when this table's engine reaches status==='finished'.
   *  The gateway/coordinator decides whether to merge or end the tournament. */
  onTableFinished(tableId: string, winner: { userId: string; chips: number }): Promise<void>
  /** Called at next_hand boundary after a scheduled removal executes. */
  onTransferRemoved(transferId: string, userId: string, chips: number): Promise<void>
  /** Called at next_hand boundary after a scheduled addition executes. */
  onTransferAdded(transferId: string, userId: string): Promise<void>
  /** Returns the authoritative wall-clock blind level and when it started (ms).
   *  All tables in the tournament share a single blind clock stored in the DB. */
  getBlindLevel(): Promise<{ level: number; levelStartedAt: number }>
}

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
