import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import type { TableConfig } from '@poker/table'
import type { Gateway } from './gateway.js'
import type { SngService, Logger } from './types.js'

export async function recoverRooms(
  pool: Pool,
  redis: Redis,
  sngService: SngService,
  log: Logger,
  gateway: Gateway,
): Promise<void> {
  const { rows } = await pool.query<{ table_id: string; sng_id: string }>(
    `SELECT table_id, sng_id FROM room_registry WHERE status IN ('running', 'needs_review')`,
  )

  for (const row of rows) {
    await recoverOne(row.table_id, row.sng_id, pool, redis, sngService, log, gateway)
  }
}

async function recoverOne(
  tableId: string,
  sngId: string,
  pool: Pool,
  redis: Redis,
  sngService: SngService,
  log: Logger,
  gateway: Gateway,
): Promise<void> {
  // Fetch room type upfront — needed to branch SNG vs MTT recovery paths
  const { rows: [roomRow] } = await pool.query<{ tournament_type: string }>(
    `SELECT tournament_type FROM room_registry WHERE table_id = $1`,
    [tableId],
  )
  const tournamentType = roomRow?.tournament_type ?? 'sng'

  // 1. Hand history exists → table finished before crash
  const { rows } = await pool.query<{ placements: { userId: string; place: number }[] }>(
    `SELECT placements FROM hand_histories WHERE table_id = $1`,
    [tableId],
  )

  if (rows.length > 0) {
    log.info({ tableId, sngId }, 'Recovery: found hand history')

    // For MTT tables, results are recorded at tournament-level by the coordinator;
    // single-table placements are not the final payout. Just mark the room finished.
    if (tournamentType === 'mtt') {
      log.info({ tableId, sngId }, 'Recovery: MTT table — skipping single-table payout')
      await pool.query(
        `UPDATE room_registry SET status = 'finished', updated_at = now() WHERE table_id = $1`,
        [tableId],
      )
      return
    }

    try {
      await sngService.recordResults(sngId, rows[0]!.placements)
      await pool.query(
        `UPDATE room_registry SET status = 'finished', updated_at = now() WHERE table_id = $1`,
        [tableId],
      )
      log.info({ tableId }, 'Recovery: results recorded')
    } catch (err) {
      log.error({ err, tableId }, 'Recovery: failed to record results')
    }
    return
  }

  // 2. Snapshot in Redis → restore the live room and resume
  const snapshot = await redis.get(`room:snapshot:${tableId}`)
  if (snapshot) {
    try {
      const { rows: cfgRows } = await pool.query<{ table_config: TableConfig }>(
        `SELECT table_config FROM room_registry WHERE table_id = $1`,
        [tableId],
      )
      if (cfgRows.length > 0) {
        gateway.restoreRoom(tableId, sngId, cfgRows[0].table_config, snapshot)
        log.info({ tableId, sngId }, 'Recovery: room restored from snapshot')
        return
      }
      log.warn({ tableId, sngId }, 'Recovery: snapshot found but no table_config — falling through to cancel')
    } catch (err) {
      log.error({ err, tableId, sngId }, 'Recovery: snapshot restore failed — falling through to cancel')
    }
  }

  // 3. No usable snapshot or history → preserve funds and require review.
  // We cannot safely infer a winner from an interrupted in-memory game, so a
  // refund is a financial decision for an operator—not an automatic recovery.
  log.error({ tableId, sngId }, 'Recovery: no usable state; marking room needs_review')
  try {
    await pool.query(
      `UPDATE room_registry SET status = 'needs_review', updated_at = now() WHERE table_id = $1`,
      [tableId],
    )
    log.info({ tableId, sngId }, 'Recovery: room marked needs_review')
  } catch (err) {
    log.error({ err, tableId, sngId }, 'Recovery: failed to mark room needs_review')
  }
}
