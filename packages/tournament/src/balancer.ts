import type { TableSummary, PlayerMove, MergePlan, SeatAssignment } from './types.js'

/** Returns the minimal set of moves so no two tables differ by more than 1 player.
 *  Moves players one at a time from the largest table to the smallest.
 *  ponytail: greedy O(n²) is fine — table counts are tiny (max ~8 tables). */
export function computeRebalanceMoves(tables: TableSummary[]): PlayerMove[] {
  if (tables.length <= 1) return []

  // Deep-copy player arrays so we can mutate for simulation
  const state = tables.map(t => ({ tableId: t.tableId, players: [...t.players] }))
  const moves: PlayerMove[] = []

  for (;;) {
    state.sort((a, b) => b.players.length - a.players.length)
    const largest = state[0]!
    const smallest = state[state.length - 1]!
    if (largest.players.length - smallest.players.length <= 1) break

    // Move the last player from largest to smallest
    const player = largest.players.pop()!
    moves.push({ userId: player.userId, chips: player.chips, fromTableId: largest.tableId, toTableId: smallest.tableId })
    smallest.players.push(player)
  }

  return moves
}

/** Returns a merge plan when the remaining players fit on fewer tables than currently active.
 *  Returns null if no merge is needed. */
export function shouldMergeTables(tables: TableSummary[], maxPerTable: number): MergePlan | null {
  const totalPlayers = tables.reduce((sum, t) => sum + t.players.length, 0)
  const tablesNeeded = Math.ceil(totalPlayers / maxPerTable)

  if (tablesNeeded >= tables.length) return null

  // Keep tables with the most players to minimise moves
  const sorted = [...tables].sort((a, b) => b.players.length - a.players.length)
  const receiving = sorted.slice(0, tablesNeeded)
  const closing = sorted.slice(tablesNeeded)

  // Assign closing players to receivers using a greedy capacity fill
  const capacities = receiving.map(t => ({ tableId: t.tableId, available: maxPerTable - t.players.length }))
  const moves: PlayerMove[] = []

  for (const closingTable of closing) {
    for (const player of closingTable.players) {
      capacities.sort((a, b) => b.available - a.available)
      const target = capacities[0]!
      moves.push({ userId: player.userId, chips: player.chips, fromTableId: closingTable.tableId, toTableId: target.tableId })
      target.available--
    }
  }

  return {
    closingTableIds: closing.map(t => t.tableId),
    receivingTableIds: receiving.map(t => t.tableId),
    moves,
  }
}

/** Round-robin seat assignment across ceil(n/maxPerTable) tables.
 *  Called once at tournament start after shuffling userIds. */
export function assignTournamentSeats(userIds: string[], maxPerTable: number): SeatAssignment[] {
  const tableCount = Math.ceil(userIds.length / maxPerTable)
  const seatCounters = new Array<number>(tableCount).fill(0)

  return userIds.map((userId, i) => {
    const tableIndex = i % tableCount
    const seatIndex = seatCounters[tableIndex]!
    seatCounters[tableIndex]!++
    return { userId, tableIndex, seatIndex }
  })
}
