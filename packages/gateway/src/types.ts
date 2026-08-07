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
export const ResumeMsg = z.object({ type: z.literal('resume'), tableId: z.string(), lastSeq: z.number().int() })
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

export interface FinishedMsg {
  type: 'finished'
  tableId: string
  placements: { userId: string; place: number }[]
}

export interface ReadyMsg {
  type: 'ready'
  tables: string[]  // tableIds the user is seated at
}

export interface PongMsg {
  type: 'pong'
}

export type ServerMessage = StateMsg | RejectedMsg | FinishedMsg | ReadyMsg | PongMsg

// ── SNG service interface (injected; implementation lives in @poker/sng when built) ──

export interface SngService {
  recordResults(sngId: string, placements: { userId: string; place: number }[]): Promise<void>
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
