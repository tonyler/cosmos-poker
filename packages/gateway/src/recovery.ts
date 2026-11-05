import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import type { TableConfig } from '@poker/table'
import type { Gateway } from './gateway.js'
import type { SngService, Logger } from './types.js'

/** At startup: bring back every recorded room, and retry the ones that
 * couldn't settle. */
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

/** While running: start every recorded room this gateway isn't running, such
 * as one recorded while the gateway was down or whose start call was lost. */
export async function startMissingRooms(
  pool: Pool,
  redis: Redis,
  sngService: SngService,
  log: Logger,
  gateway: Gateway,
): Promise<void> {
  const { rows } = await pool.query<{ table_id: string; sng_id: string }>(
    `SELECT table_id, sng_id FROM room_registry WHERE status = 'running'`,
  )
  for (const row of rows) {
    if (gateway.getRoom(row.table_id)) continue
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
  // 1. Hand history exists → table finished before crash
  const { rows } = await pool.query<{ placements: { userId: string; place: number }[] }>(
    `SELECT placements FROM hand_histories WHERE table_id = $1`,
    [tableId],
  )

  if (rows.length > 0) {
    log.info({ tableId, sngId }, 'Recovery: found hand history')

    try {
      await sngService.recordResults(sngId, rows[0]!.placements)
      await pool.query(
        `UPDATE room_registry SET status = 'finished', updated_at = now() WHERE table_id = $1`,
        [tableId],
      )
      log.info({ tableId }, 'Recovery: results recorded')
    } catch (err) {
      log.error({ err, tableId }, 'Recovery: failed to record results')
      // Retried at the next gateway start, rather than every few seconds.
      await markNeedsReview(pool, log, tableId, sngId)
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
      log.warn({ tableId, sngId }, 'Recovery: snapshot found but no table_config; marking needs_review')
    } catch (err) {
      log.error({ err, tableId, sngId }, 'Recovery: snapshot restore failed; marking needs_review')
    }
    // Hands may have been played: a person decides, not a restart.
    await markNeedsReview(pool, log, tableId, sngId)
    return
  }

  // 3. No snapshot and no history: the room never started (every room saves
  // a snapshot the moment it is created). Nothing was played, so start it.
  const { rows: cfgRows } = await pool.query<{ table_config: TableConfig }>(
    `SELECT table_config FROM room_registry WHERE table_id = $1`,
    [tableId],
  )
  if (cfgRows.length > 0) {
    gateway.createRoom(tableId, sngId, cfgRows[0]!.table_config)
    log.info({ tableId, sngId }, 'Recovery: room had not started; started it')
    return
  }

  log.error({ tableId, sngId }, 'Recovery: no table config; marking needs_review')
  await markNeedsReview(pool, log, tableId, sngId)
}

async function markNeedsReview(pool: Pool, log: Logger, tableId: string, sngId: string): Promise<void> {
  await pool.query(
    `UPDATE room_registry SET status = 'needs_review', updated_at = now() WHERE table_id = $1`,
    [tableId],
  ).catch((err) => log.error({ err, tableId, sngId }, 'Recovery: failed to mark room needs_review'))
}
