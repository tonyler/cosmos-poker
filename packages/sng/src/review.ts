import type { Pool } from 'pg'
import { withSerializable } from '@poker/ledger'
import { cancelSng, recordResults } from './sng.js'
import { SngError } from './types.js'

/** Games a person has to resolve, and the three ways to resolve them.
 *
 * A game is paused when one of its tables couldn't finish on its own: its
 * results failed to record, its saved state was unreadable, or it was cut
 * off before its room was recorded. For a tournament, one paused table pauses
 * the whole tournament.
 *
 * - settle:  the table finished and its hand history has the result; record it.
 * - restart: nobody at the table is out yet; deal it again from the start with
 *            the same seats (the gateway does it: it owns rooms and snapshots).
 * - refund:  cancel the game and give every entrant their buy-in back. */

export type Resolution = 'settle' | 'restart' | 'refund'

export interface PausedTable {
  id: string
  /** The table's room as recorded: running, needs_review, … or null if never recorded. */
  room: string | null
  /** Its hand history is saved, so its result is known. */
  finished: boolean
  /** Players at the table already out (placed). */
  out: number
  players: number
}

export interface PausedGame {
  id: string
  kind: 'table' | 'tournament'
  status: string
  buyInUatom: string
  prizePoolUatom: string
  players: number
  createdAt: Date
  tables: PausedTable[]
  /** What can be done, in the order to try them. */
  resolutions: Resolution[]
}

/** A table that can't finish on its own: paused, or running with no room for an hour. */
const BROKEN_TABLE = `(
  s.status = 'needs_review'
  OR EXISTS (SELECT 1 FROM room_registry rr WHERE rr.sng_id = s.id::text AND rr.status = 'needs_review')
  OR (s.status IN ('starting', 'running') AND s.created_at < now() - interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM room_registry rr WHERE rr.sng_id = s.id::text))
)`

export async function pausedGames(pool: Pool): Promise<PausedGame[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT DISTINCT COALESCE(s.parent_id, s.id) AS id FROM sngs s
     WHERE s.starts_at IS NULL AND ${BROKEN_TABLE}
     UNION
     SELECT id FROM sngs WHERE starts_at IS NOT NULL AND status = 'needs_review'`,
  )
  const games = await Promise.all(rows.map(r => pausedGame(pool, r.id)))
  return games.filter((g): g is PausedGame => g !== null).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}

export async function pausedGame(pool: Pool, id: string): Promise<PausedGame | null> {
  const { rows: [game] } = await pool.query<{
    id: string; status: string; starts_at: Date | null; prize_pool_uatom: string; created_at: Date; buyin_uatom: string; players: number
  }>(
    `SELECT s.id, s.status, s.starts_at, s.prize_pool_uatom::text, s.created_at, t.buyin_uatom::text,
            (SELECT COUNT(*)::int FROM sng_registrations r WHERE r.sng_id = s.id AND r.unregistered_at IS NULL) AS players
     FROM sngs s JOIN sng_templates t ON t.id = s.template_id WHERE s.id = $1`,
    [id],
  )
  if (!game) return null
  const tournament = game.starts_at !== null
  const { rows: tables } = await pool.query<PausedTable>(
    `SELECT s.id, rr.status AS room,
            EXISTS (
              SELECT 1 FROM hand_histories h
              WHERE h.table_id = s.id::text
                AND jsonb_typeof(h.placements) = 'array'
                AND jsonb_array_length(h.placements) > 0
            ) AS finished,
            (SELECT COUNT(*)::int FROM sng_registrations r WHERE r.sng_id = s.id AND r.unregistered_at IS NULL AND r.finish_place IS NOT NULL) AS out,
            (SELECT COUNT(*)::int FROM sng_registrations r WHERE r.sng_id = s.id AND r.unregistered_at IS NULL) AS players
     FROM sngs s LEFT JOIN room_registry rr ON rr.sng_id = s.id::text
     WHERE ${tournament ? 's.parent_id = $1' : 's.id = $1'} AND s.status <> 'finished' AND ${BROKEN_TABLE}
     ORDER BY s.created_at`,
    [id],
  )
  if (tables.length === 0 && game.status !== 'needs_review') return null

  const resolutions: Resolution[] = []
  if (tables.length > 0 && tables.every(t => t.finished)) resolutions.push('settle')
  if (tables.length > 0 && tables.every(t => t.finished || (t.room !== null && t.out === 0))) {
    if (!resolutions.includes('settle')) resolutions.push('restart')
  }
  if (game.status !== 'finished' && game.status !== 'cancelled') resolutions.push('refund')

  return {
    id: game.id,
    kind: tournament ? 'tournament' : 'table',
    status: game.status,
    buyInUatom: game.buyin_uatom,
    prizePoolUatom: game.prize_pool_uatom,
    players: game.players,
    createdAt: game.created_at,
    tables,
    resolutions,
  }
}

/** Resolve a paused game, as `operator`: written to the audit log
 * (admin_actions), and the game's open alerts are closed. */
export async function resolveGame(pool: Pool, id: string, how: Resolution, operator: string): Promise<void> {
  const detail = await resolve(pool, id, how)
  await pool.query(
    `INSERT INTO admin_actions (operator, command, target_type, target_id, detail) VALUES ($1, $2, 'sng', $3, $4)`,
    [operator, `resolve ${how}`, id, JSON.stringify(detail)],
  )
  await pool.query(
    `UPDATE alerts SET resolved_at = now()
     WHERE resolved_at IS NULL AND (detail->>'sngId' = $1::text OR detail->>'sngId' IN (SELECT id::text FROM sngs WHERE parent_id::text = $1::text))`,
    [id],
  )
}

async function resolve(pool: Pool, id: string, how: Resolution): Promise<Record<string, unknown>> {
  const game = await pausedGame(pool, id)
  if (!game) throw new SngError('Game not found or not paused', 'NOT_PAUSED')
  if (!game.resolutions.includes(how)) {
    throw new SngError(`Can't ${how} this game; it can be: ${game.resolutions.join(', ') || 'nothing'}`, 'INVALID_RESOLUTION')
  }

  if (how === 'refund') {
    const { rows: [source] } = await pool.query('SELECT escrow_contract,wallet_creator FROM sngs WHERE id=$1', [id])
    if (source?.escrow_contract) throw new SngError('Legacy contract requires review', 'LEGACY_ESCROW')
    if (source?.wallet_creator) {
      await cancelSng(pool, id, 'admin refund', true)
      return { refunded: game.players }
    }
    // Cancel the tables still in play: the gateway closes their rooms.
    await pool.query(
      `UPDATE sngs SET status = 'cancelled', cancelled_at = now()
       WHERE (id = $1 OR parent_id = $1) AND id <> $1 AND status IN ('starting', 'running', 'needs_review')`,
      [id],
    )
    await pool.query(
      `UPDATE room_registry SET status = 'cancelled', updated_at = now()
       WHERE sng_id IN (SELECT id::text FROM sngs WHERE id = $1 OR parent_id = $1) AND status IN ('running', 'needs_review', 'restart')`,
      [id],
    )
    await cancelSng(pool, id, 'admin refund', true)
    return { refunded: game.players }
  }

  for (const table of game.tables) {
    if (how === 'settle' || table.finished) {
      // The hand history has the table's final placements.
      const { rows: [history] } = await pool.query<{ placements: { userId: string; place: number }[] }>(
        `SELECT placements FROM hand_histories WHERE table_id = $1`, [table.id],
      )
      await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1 AND status = 'needs_review'`, [table.id])
      await recordResults(pool, table.id, history!.placements)
      await pool.query(`UPDATE room_registry SET status = 'finished', updated_at = now() WHERE sng_id = $1`, [table.id])
    } else {
      await withSerializable(pool, async (client) => {
        await client.query(`UPDATE sngs SET status = 'running' WHERE id = $1 AND status = 'needs_review'`, [table.id])
        await client.query(`UPDATE room_registry SET status = 'restart', updated_at = now() WHERE sng_id = $1`, [table.id])
      })
    }
  }
  // A tournament carries on from here: its next tick seats the next round or pays out.
  if (game.kind === 'tournament') {
    await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1 AND status = 'needs_review'`, [id])
  }
  return { tables: game.tables.map(t => t.id) }
}
