import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import type { SngService, Logger } from './types.js'

export async function recoverRooms(
  pool: Pool,
  redis: Redis,
  sngService: SngService,
  log: Logger,
): Promise<void> {
  // Find rooms that were running but have no recorded results
  const { rows } = await pool.query<{ table_id: string; sng_id: string }>(
    `SELECT table_id, sng_id FROM room_registry WHERE status = 'running'`,
  )

  for (const row of rows) {
    await recoverOne(row.table_id, row.sng_id, pool, redis, sngService, log)
  }
}

async function recoverOne(
  tableId: string,
  sngId: string,
  pool: Pool,
  redis: Redis,
  sngService: SngService,
  log: Logger,
): Promise<void> {
  // Check if hand history was persisted before the crash
  const { rows } = await pool.query<{
    event_log: unknown[]
    placements: { userId: string; place: number }[]
  }>(
    `SELECT event_log, placements FROM hand_histories WHERE table_id = $1`,
    [tableId],
  )

  if (rows.length > 0) {
    // History exists — extract placements and record results
    const { placements } = rows[0]
    log.info({ tableId, sngId }, 'Recovery: found hand history, recording results')
    try {
      await sngService.recordResults(sngId, placements)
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

  // No history — we lost the state mid-tournament. Cannot safely infer placements.
  log.error(
    { tableId, sngId },
    'Recovery: no hand history found for running room — moving to needs_review. Manual resolution required.',
  )
  await pool.query(
    `UPDATE room_registry SET status = 'needs_review', updated_at = now() WHERE table_id = $1`,
    [tableId],
  )
}
