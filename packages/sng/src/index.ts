import type { Pool } from 'pg'
import { recordResults, recordEarlyEnd, cancelSng as _cancelSng, completeRoom, failRoom, markEliminated as _markEliminated } from './sng.js'

// ponytail: inline the SngService shape to break the sng↔gateway circular dep
export function createSngService(pool: Pool): {
  markEliminated(sngId: string, userId: string, place: number): Promise<void>
  recordResults(sngId: string, placements: { userId: string; place: number }[]): Promise<void>
  recordEarlyEnd(sngId: string, chipStacks: { userId: string; chips: number }[]): Promise<void>
  cancelSng(sngId: string, reason: string): Promise<void>
  completeRoom(tableId: string): Promise<void>
  failRoom(tableId: string): Promise<void>
} {
  return {
    markEliminated: (sngId, userId, place) => _markEliminated(pool, sngId, userId, place),
    recordResults: (sngId, placements) => recordResults(pool, sngId, placements),
    recordEarlyEnd: (sngId, chipStacks) => recordEarlyEnd(pool, sngId, chipStacks),
    cancelSng: (sngId, reason) => _cancelSng(pool, sngId, reason, true),
    completeRoom: (tableId) => completeRoom(pool, tableId),
    failRoom: (tableId) => failRoom(pool, tableId),
  }
}

export {
  createTemplate,
  createSng,
  markEliminated,
  createSngWithBuyIn,
  register,
  registerInTx,
  unregister,
  cancelSng,
  assignSeats,
  recordResults,
  recordEarlyEnd,
  registerRoom,
  tablesToLaunch,
  completeRoom,
  failRoom,
  cancelEmptySngs,
  listOpenSngs,
  getSng,
  activeConflict,
  unregisterAll,
} from './sng.js'
export { payoutSplit, TABLE_SIZE } from './payouts.js'
export { createJoinRequest, confirmJoinRequest, getJoinRequestByCode, getJoinRequest, expireJoinRequest, getPayoutAddresses } from './join.js'
export type { JoinRequest } from './join.js'
export * from './types.js'
export { pausedGames, pausedGame, resolveGame } from './review.js'
export type { PausedGame, PausedTable, Resolution } from './review.js'
