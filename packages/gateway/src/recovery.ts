import type { Pool } from 'pg'
import { notify } from '@poker/ledger'
import type { Redis } from 'ioredis'
import type { TableConfig } from '@poker/table'
import type { ChessConfig, ChessResult, ChessState } from '@poker/chess'
import { fromJSON } from '@poker/chess'
import type { Gateway } from './gateway.js'
import type { SngService, ChessMatchService, Logger } from './types.js'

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
    `SELECT table_id, sng_id FROM room_registry WHERE game_type = 'poker' AND status IN ('running', 'needs_review')`,
  )

  for (const row of rows) {
    await recoverOne(row.table_id, row.sng_id, pool, redis, sngService, log, gateway)
  }
}

/** While running, every few seconds: make the rooms here match their records.
 * - running, but not here: start it (recorded while this gateway was down, or
 *   its start call was lost) or bring it back from its snapshot;
 * - restart (an admin's call): deal it again from the start, same seats;
 * - cancelled (refunded) but still here: close it. */
export async function syncRooms(
  pool: Pool,
  redis: Redis,
  sngService: SngService,
  log: Logger,
  gateway: Gateway,
): Promise<void> {
  const { rows } = await pool.query<{ table_id: string; sng_id: string; status: string; table_config: TableConfig }>(
    `SELECT table_id, sng_id, status, table_config FROM room_registry
     WHERE game_type = 'poker' AND (status IN ('running', 'restart') OR (status = 'cancelled' AND table_id = ANY($1)))`,
    [gateway.roomIds()],
  )
  for (const row of rows) {
    if (row.status === 'cancelled') {
      gateway.closeRoom(row.table_id)
      log.info({ tableId: row.table_id }, 'Room closed: game cancelled')
      continue
    }
    if (row.status === 'restart') {
      gateway.closeRoom(row.table_id, { quietly: true })
      await redis.del(`room:snapshot:${row.table_id}`)
      gateway.createRoom(row.table_id, row.sng_id, row.table_config)
      await pool.query(`UPDATE room_registry SET status = 'running', updated_at = now() WHERE table_id = $1 AND status = 'restart'`, [row.table_id])
      log.info({ tableId: row.table_id }, 'Room restarted from the start')
      continue
    }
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
    const placements = rows[0]!.placements
    if (!Array.isArray(placements) || placements.length === 0) {
      log.error({ tableId, sngId }, 'Recovery: hand history has empty placements; marking needs_review')
      await markNeedsReview(pool, log, tableId, sngId)
      return
    }
    log.info({ tableId, sngId }, 'Recovery: found hand history')

    try {
      await sngService.recordResults(sngId, placements)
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

  // 1b. If the SNG already settled (e.g. crash between recordEarlyEnd and persistHistory),
  // close the room_registry entry instead of reopening a finished table from its snapshot.
  const { rows: [sngRow] } = await pool.query<{ status: string }>(
    `SELECT status FROM sngs WHERE id::text = $1`,
    [sngId],
  ).catch(() => ({ rows: [] as { status: string }[] }))
  if (sngRow?.status === 'finished' || sngRow?.status === 'cancelled') {
    await pool.query(
      `UPDATE room_registry SET status = $2, updated_at = now() WHERE table_id = $1`,
      [tableId, sngRow.status],
    )
    log.info({ tableId, sngId, status: sngRow.status }, 'Recovery: SNG already settled; closed room')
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
  await notify({ tableId, sngId, reason: 'table paused: it could not be recovered' })
  await pool.query(
    `UPDATE room_registry SET status = 'needs_review', updated_at = now() WHERE table_id = $1`,
    [tableId],
  ).catch((err) => log.error({ err, tableId, sngId }, 'Recovery: failed to mark room needs_review'))
}

interface ChessRegistryRow {
  table_id: string
  status: string
  table_config: ChessConfig
  chess_state: ChessState | null
}

export async function syncChessRooms(
  pool: Pool,
  redis: Redis,
  chessService: ChessMatchService,
  log: Logger,
  gateway: Gateway,
  startup = false,
): Promise<void> {
  const { rows } = await pool.query<ChessRegistryRow>(
    `SELECT table_id, status, table_config, chess_state FROM room_registry r
     WHERE game_type = 'chess' AND (
       (status = 'running' AND NOT (table_id = ANY($1)))
       OR (status = 'cancelled' AND table_id = ANY($1))
       OR (status = 'needs_review' AND NOT (table_id = ANY($1)) AND (
         $2 OR (updated_at < now() - interval '1 minute' AND (
           chess_state->>'result' IS NOT NULL OR EXISTS (
             SELECT 1 FROM chess_histories WHERE match_id = r.table_id
           )
         ))
       ))
     )`,
    [gateway.chessRoomIds(), startup],
  )
  for (const row of rows) {
    if (row.status === 'cancelled') {
      const room = gateway.getChessRoom(row.table_id)
      room?.broadcast(JSON.stringify({ type: 'chess_cancelled', matchId: row.table_id }))
      room?.destroy()
      continue
    }
    try {
      await recoverChessRoom(row, pool, redis, chessService, gateway)
    } catch (err) {
      log.error({ err, matchId: row.table_id }, 'Chess recovery failed')
      if (row.status === 'running') {
        await notify({ tableId: row.table_id, sngId: row.table_id, reason: 'chess match could not be recovered' })
          .catch(failure => log.error({ failure, matchId: row.table_id }, 'Failed to send chess recovery alert'))
      }
      await chessService.failRoom(row.table_id)
        .catch(failure => log.error({ failure, matchId: row.table_id }, 'Failed to mark chess room needs_review'))
    }
  }
}

async function recoverChessRoom(
  row: ChessRegistryRow,
  pool: Pool,
  redis: Redis,
  chessService: ChessMatchService,
  gateway: Gateway,
): Promise<void> {
  const { table_id: matchId, table_config: config } = row
  const { rows: [history] } = await pool.query<{ result: { winner: ChessResult; reason?: string } }>(
    `SELECT result FROM chess_histories WHERE match_id = $1`,
    [matchId],
  )
  if (history) {
    const { winner, reason } = history.result
    const winnerId = winner === 'white' ? config.whiteUserId : winner === 'black' ? config.blackUserId : null
    await chessService.recordResult(matchId, winner, winnerId, reason)
    await chessService.completeRoom(matchId)
    return
  }

  let state = row.chess_state
  if (!state) {
    const legacySnapshot = await redis.get(`chess:snapshot:${matchId}`)
    if (!legacySnapshot) throw new Error('Chess room has no recoverable position')
    state = fromJSON(legacySnapshot)
    await pool.query(`UPDATE room_registry SET chess_state = $2 WHERE table_id = $1 AND chess_state IS NULL`,
      [matchId, JSON.stringify(state)])
  }
  if (state.config.matchId !== matchId || state.config.whiteUserId !== config.whiteUserId ||
      state.config.blackUserId !== config.blackUserId || state.config.botUserId !== config.botUserId) {
    throw new Error('Chess position does not match the room configuration')
  }
  if (row.status === 'needs_review' && !state.result) return
  gateway.restoreChessRoom(state)
}
