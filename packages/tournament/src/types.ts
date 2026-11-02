import type { BlindLevelSpec } from '@poker/sng'

/** A snapshot of one physical table's state, provided by the gateway. */
export interface TableSummary {
  tableId: string
  players: { userId: string; chips: number }[]
}

/** A single player move between tables. */
export interface PlayerMove {
  userId: string
  chips: number
  fromTableId: string
  toTableId: string
}

/** Result of shouldMergeTables: which tables close and which receive players. */
export interface MergePlan {
  closingTableIds: string[]
  receivingTableIds: string[]
  moves: PlayerMove[]
}

/** Seat assignment produced by assignTournamentSeats. */
export interface SeatAssignment {
  userId: string
  tableIndex: number
  seatIndex: number
}

/** Config for one table at tournament start, returned by coordinator.startTournament. */
export interface TableStartConfig {
  tableId: string      // UUID from tournament_tables row
  tableIndex: number
  seats: { userId: string; seatIndex: number; chips: number }[]
}

/** An elimination event with tiebreaker info. */
export interface Elimination {
  userId: string
  eliminatedAt: Date
  startingChips: number  // for tiebreaking simultaneous eliminations
}

/** Final finish placement. */
export interface Placement {
  userId: string
  place: number
}

/** A pending player transfer row from the DB. */
export interface PendingTransfer {
  id: string
  sngId: string
  userId: string
  fromTableId: string
  toTableId: string
  chips: number
  requestedAt: Date
  removedAt: Date | null
  addedAt: Date | null
}

export type { BlindLevelSpec }
