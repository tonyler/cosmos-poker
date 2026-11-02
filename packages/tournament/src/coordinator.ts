import crypto from 'node:crypto'
import type { Pool } from 'pg'
import type { BlindLevelSpec } from '@poker/sng'
import type { TableSummary, PlayerMove, TableStartConfig, PendingTransfer, Placement } from './types.js'
import { assignTournamentSeats, computeRebalanceMoves, shouldMergeTables } from './balancer.js'
import { assignFinishPlaces } from './placements.js'

function newUuid(): string {
  return crypto.randomUUID()
}

function rowToTransfer(row: any): PendingTransfer {
  return {
    id: row.id,
    sngId: row.sng_id,
    userId: row.user_id,
    fromTableId: row.from_table_id,
    toTableId: row.to_table_id,
    chips: row.chips,
    requestedAt: row.requested_at,
    removedAt: row.removed_at ?? null,
    addedAt: row.added_at ?? null,
  }
}

export class TournamentCoordinator {
  constructor(private readonly pool: Pool) {}

  // ── Tournament start ────────────────────────────────────────────────────────

  /** Shuffles registrations, creates tournament_tables rows, assigns seats,
   *  and returns one TableStartConfig per physical table so the gateway can
   *  create the corresponding rooms. */
  async startTournament(
    sngId: string,
    registrations: { userId: string }[],
    maxPerTable: number,
    startingChips: number,
  ): Promise<TableStartConfig[]> {
    // Fisher-Yates shuffle for fair seat assignment
    const userIds = registrations.map(r => r.userId)
    for (let i = userIds.length - 1; i > 0; i--) {
      const j = crypto.randomBytes(4).readUInt32BE(0) % (i + 1)
      ;[userIds[i], userIds[j]] = [userIds[j]!, userIds[i]!]
    }

    const assignments = assignTournamentSeats(userIds, maxPerTable)
    const tableCount = Math.ceil(userIds.length / maxPerTable)

    // Create tournament_tables rows and collect their UUIDs
    const tableIds: string[] = []
    for (let i = 0; i < tableCount; i++) {
      const id = newUuid()
      await this.pool.query(
        `INSERT INTO tournament_tables (id, sng_id, table_index, status)
         VALUES ($1, $2, $3, 'active')`,
        [id, sngId, i],
      )
      tableIds.push(id)
    }

    // Update registrations with seat_index and tournament_table_id
    for (const a of assignments) {
      const tableId = tableIds[a.tableIndex]!
      await this.pool.query(
        `UPDATE sng_registrations
         SET seat_index = $3, tournament_table_id = $4
         WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL`,
        [sngId, a.userId, a.seatIndex, tableId],
      )
    }

    // Start the blind clock
    await this.pool.query(
      `UPDATE sngs SET current_blind_level = 0, blind_level_started_at = now()
       WHERE id = $1`,
      [sngId],
    )

    // Build TableStartConfig[]
    const byTable = new Map<number, TableStartConfig>()
    for (let i = 0; i < tableCount; i++) {
      byTable.set(i, { tableId: tableIds[i]!, tableIndex: i, seats: [] })
    }
    for (const a of assignments) {
      byTable.get(a.tableIndex)!.seats.push({
        userId: a.userId,
        seatIndex: a.seatIndex,
        chips: startingChips,
      })
    }

    return [...byTable.values()]
  }

  // ── Eliminations ────────────────────────────────────────────────────────────

  /** Records a player elimination. Call this when the table engine reports a bust. */
  async recordElimination(sngId: string, userId: string, tableId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO tournament_eliminations (sng_id, user_id, table_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (sng_id, user_id) DO NOTHING`,
      [sngId, userId, tableId],
    )
  }

  // ── Blind level ─────────────────────────────────────────────────────────────

  /** Calculates current blind level index from wall-clock time.
   *  The last level is held indefinitely once reached. */
  getCurrentBlindLevel(startedAt: Date, blindStructure: BlindLevelSpec[]): number {
    let elapsed = Date.now() - startedAt.getTime()
    for (let i = 0; i < blindStructure.length; i++) {
      const level = blindStructure[i]!
      if (elapsed < level.durationMs) return i
      elapsed -= level.durationMs
    }
    return blindStructure.length - 1
  }

  /** Advances the stored blind level by 1 and resets the clock.
   *  Returns the new level index. */
  async advanceBlindLevel(sngId: string): Promise<number> {
    const { rows: [row] } = await this.pool.query<{ current_blind_level: number }>(
      `UPDATE sngs
       SET current_blind_level = current_blind_level + 1,
           blind_level_started_at = now()
       WHERE id = $1
       RETURNING current_blind_level`,
      [sngId],
    )
    return row!.current_blind_level
  }

  // ── Transfers ───────────────────────────────────────────────────────────────

  /** Given the current live table state (from the gateway), computes needed
   *  player moves (rebalance or merge) and persists them as pending transfers.
   *  Returns the created transfer rows. */
  async queueRebalance(sngId: string, tables: TableSummary[], maxPerTable: number): Promise<PendingTransfer[]> {
    const merge = shouldMergeTables(tables, maxPerTable)
    const moves: PlayerMove[] = merge ? merge.moves : computeRebalanceMoves(tables)

    if (moves.length === 0) return []

    const transfers: PendingTransfer[] = []
    for (const move of moves) {
      const { rows: [row] } = await this.pool.query(
        `INSERT INTO tournament_transfers
           (sng_id, user_id, from_table_id, to_table_id, chips)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [sngId, move.userId, move.fromTableId, move.toTableId, move.chips],
      )
      transfers.push(rowToTransfer(row))
    }

    // Mark closing tables as merged
    if (merge) {
      for (const closingId of merge.closingTableIds) {
        await this.closeTable(closingId, 'merged')
      }
    }

    return transfers
  }

  /** Returns all incomplete transfers for this tournament (added_at IS NULL). */
  async getPendingTransfers(sngId: string): Promise<PendingTransfer[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM tournament_transfers
       WHERE sng_id = $1 AND added_at IS NULL
       ORDER BY requested_at`,
      [sngId],
    )
    return rows.map(rowToTransfer)
  }

  /** Call after the player has been removed from the source room. */
  async ackTransferRemoved(transferId: string): Promise<void> {
    await this.pool.query(
      `UPDATE tournament_transfers SET removed_at = now() WHERE id = $1`,
      [transferId],
    )
  }

  /** Call after the player has been added to the destination room. */
  async ackTransferAdded(transferId: string): Promise<void> {
    await this.pool.query(
      `UPDATE tournament_transfers SET added_at = now() WHERE id = $1`,
      [transferId],
    )
  }

  // ── Table lifecycle ─────────────────────────────────────────────────────────

  async closeTable(tableId: string, status: 'merged' | 'finished'): Promise<void> {
    await this.pool.query(
      `UPDATE tournament_tables
       SET status = $2, merged_at = now()
       WHERE id = $1`,
      [tableId, status],
    )
  }

  // ── Tournament completion ───────────────────────────────────────────────────

  /** Returns true when exactly 1 player remains across the whole tournament. */
  async isComplete(sngId: string, totalPlayers: number): Promise<boolean> {
    const { rows: [row] } = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM tournament_eliminations WHERE sng_id = $1`,
      [sngId],
    )
    return Number(row!.count) === totalPlayers - 1
  }

  /** Builds the final placement list for all players.
   *  winnerId is the last surviving player (place 1).
   *  The startingChips map is used for same-timestamp tiebreaking. */
  async computeFinalPlacements(
    sngId: string,
    winnerId: string,
    startingChipsById: Map<string, number>,
  ): Promise<Placement[]> {
    const { rows } = await this.pool.query(
      `SELECT user_id, eliminated_at FROM tournament_eliminations WHERE sng_id = $1`,
      [sngId],
    )

    const eliminations = rows.map((r: any) => ({
      userId: r.user_id as string,
      eliminatedAt: r.eliminated_at as Date,
      startingChips: startingChipsById.get(r.user_id) ?? 0,
    }))

    const totalPlayers = eliminations.length + 1  // +1 for winner
    const placements = assignFinishPlaces(eliminations, totalPlayers)

    // Winner always gets place 1
    placements.push({ userId: winnerId, place: 1 })

    return placements
  }
}
