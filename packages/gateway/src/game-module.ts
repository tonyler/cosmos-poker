import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import type { Logger } from './types.js'

export const GATEWAY_GAME_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/

/** Minimal contract any live board-game room implements to plug into Gateway. */
export interface GameRoom {
  readonly id: string
  isParticipant(userId: string): boolean
  join(userId: string, ws: WebSocket): void
  leave(userId: string, ws: WebSocket): void
  stop(): Promise<void>
  destroy(): void
}

export interface GatewaySyncContext {
  pool: Pool
  redis: Redis
  log: Logger
  startup: boolean
}

/**
 * Pluggable backend game module for Gateway.
 * Registering a GatewayGameModule wires WebSocket message routing,
 * session-checked dispatch, reconnect auto-join, room_registry recovery,
 * and clean shutdown without modifying Gateway core.
 */
export interface GatewayGameModule {
  /** Matches room_registry.game_type, wallet_tickets.game_type, and frontend GameModule.id. */
  readonly id: string
  /** Client WebSocket `type` values owned by this module. */
  readonly messageTypes: readonly string[]
  /** Active rooms currently hosted by this module. */
  getRooms(): Iterable<GameRoom>
  /** Handle an authenticated, session-revalidated client message. */
  handleMessage(userId: string, ws: WebSocket, msg: Record<string, unknown>): void | Promise<void>
  /** Optional periodic / startup recovery hook reading room_registry. */
  syncRooms?(ctx: GatewaySyncContext): Promise<void>
  /** Optional shutdown hook (defaults to stopping every room returned by getRooms()). */
  closeAll?(): Promise<void>
}
