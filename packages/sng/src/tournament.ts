import crypto from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { withSerializable } from '@poker/ledger'
import { SngError } from './types.js'
import type { PayoutSpec, Sng } from './types.js'
import { chargeEntries, placeOut, recordResults, rowToSng } from './sng.js'

/** A tournament is a game with a start time. At the start, entrants are split
 * into tables of up to six. Each table is an ordinary game; its winner moves to
 * the next round. The round with a single table is the final, and its result
 * pays the tournament's prize pool.
 *
 * Players are placed the moment they go out: the earlier you go out, the worse
 * your place, wherever you were sitting. */
export const TOURNAMENT_PLAYERS = 36
export const TABLE_SIZE = 6

const SPLITS: Record<number, number[]> = { 1: [10000], 2: [6500, 3500], 3: [5000, 3000, 2000] }

/** How a tournament of this many players pays, in basis points by place:
 * 1 place up to 3 players, 2 up to two tables, then 3 (once the final has
 * at least three players). */
export function payoutSplit(players: number): PayoutSpec[] {
  let finalists = players
  while (finalists > TABLE_SIZE) finalists = Math.ceil(finalists / TABLE_SIZE)
  const paid = players <= 3 ? 1 : players <= 2 * TABLE_SIZE ? 2 : Math.min(3, finalists)
  return SPLITS[paid]!.map((pctBps, i) => ({ place: i + 1, pctBps }))
}

export async function createTournament(pool: Pool, buyinUatom: bigint, startsAt: Date): Promise<Sng> {
  if (buyinUatom < 0n) throw new SngError('Buy-in cannot be negative', 'INVALID_BUYIN')
  if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
    throw new SngError('Start time must be in the future', 'INVALID_START')
  }
  if (startsAt.getTime() > Date.now() + 7 * 24 * 60 * 60 * 1000) {
    throw new SngError('Start time must be within a week', 'INVALID_START')
  }
  // Same chips, blinds and payouts as a table; only the field size differs.
  const { rows: [template] } = await pool.query(
    `INSERT INTO sng_templates
       (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure, payout_structure, active)
     SELECT 'Tournament', $1, 0, $2, starting_chips, blind_structure, payout_structure, false
       FROM sng_templates WHERE active = true ORDER BY created_at DESC LIMIT 1
     RETURNING id`,
    [buyinUatom.toString(), TOURNAMENT_PLAYERS],
  )
  if (!template) throw new SngError('No template configured', 'NO_TEMPLATE')
  const { rows: [row] } = await pool.query(
    `INSERT INTO sngs (template_id, status, starts_at) VALUES ($1, 'registering', $2) RETURNING *`,
    [template.id, startsAt],
  )
  return rowToSng(row)
}

/** Move every due tournament one step: start it, seat the next round, or pay
 * it out. Safe to call as often as you like. Seated tables are left `starting`
 * for tablesToLaunch. */
export async function tickTournaments(
  pool: Pool,
  opts: { now?: Date; charge?: boolean; onError?: (err: unknown, tournamentId: string) => void } = {},
): Promise<void> {
  const now = opts.now ?? new Date()
  const { rows: due } = await pool.query<{ id: string }>(
    `SELECT id FROM sngs
     WHERE starts_at IS NOT NULL
       AND ((status = 'registering' AND starts_at <= $1) OR status = 'running')`,
    [now],
  )
  // One tournament at a time, so a broken one cannot hold up the rest.
  for (const { id } of due) {
    try {
      await step(pool, id, now, opts.charge ?? true)
    } catch (err) {
      opts.onError?.(err, id)
    }
  }
}

async function step(pool: Pool, id: string, now: Date, charge: boolean): Promise<void> {
  const final = await withSerializable(pool, async (client) => {
    const { rows: [t] } = await client.query(`SELECT * FROM sngs WHERE id = $1 FOR UPDATE`, [id])
    if (!t) return false

    if (t.status === 'registering') {
      if (new Date(t.starts_at) > now) return false
      // Players who self-excluded since registering are not dealt in.
      await client.query(
        `UPDATE sng_registrations r SET unregistered_at = now() FROM users u
         WHERE r.sng_id = $1 AND r.unregistered_at IS NULL AND u.id = r.user_id AND u.self_excluded_until > now()`,
        [id],
      )
      const { rows: [{ count }] } = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`, [id],
      )
      if (count < 2) {
        // Registrations are reservations, so nothing was charged.
        await client.query(`UPDATE sng_registrations SET unregistered_at = now() WHERE sng_id = $1 AND unregistered_at IS NULL`, [id])
        await client.query(`UPDATE sngs SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [id])
        return false
      }
      const players = await chargeEntries(client, id, 'running', charge)
      // Each tournament has its own template, so its split can follow its field.
      await client.query(`UPDATE sng_templates SET payout_structure = $2 WHERE id = $1`,
        [t.template_id, JSON.stringify(payoutSplit(players.length))])
      await seatRound(client, t, 1, players)
      return false
    }

    if (t.status !== 'running') return false
    const { rows: tables } = await client.query<{ id: string; status: string; round: number }>(
      `SELECT id, status, round FROM sngs
       WHERE parent_id = $1 AND round = (SELECT max(round) FROM sngs WHERE parent_id = $1)
       ORDER BY created_at, id`,
      [id],
    )
    if (tables.length === 0) return false
    if (tables.some(table => table.status === 'cancelled' || table.status === 'needs_review')) {
      await client.query(`UPDATE sngs SET status = 'needs_review' WHERE id = $1`, [id])
      return false
    }
    if (tables.some(table => table.status !== 'finished')) return false

    // Anyone out this round but not yet placed (a missed bust) goes out now,
    // worst table place first.
    const { rows: results } = await client.query<{ user_id: string; finish_place: number }>(
      `SELECT user_id, finish_place FROM sng_registrations
       WHERE sng_id = ANY($1::uuid[]) AND unregistered_at IS NULL
       ORDER BY finish_place DESC`,
      [tables.map(table => table.id)],
    )
    await placeOut(client, id, results.filter(r => r.finish_place !== 1).map(r => r.user_id))
    const winners = results.filter(r => r.finish_place === 1).map(r => r.user_id)
    if (tables.length === 1) return true
    await seatRound(client, t, tables[0]!.round + 1, winners)
    return false
  })

  if (!final) return
  // The final is over: its winner is the only player left without a place.
  // recordResults is idempotent, so a crash here is retried on the next tick.
  const { rows } = await pool.query<{ user_id: string; finish_place: number | null }>(
    `SELECT user_id, finish_place FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`, [id],
  )
  await recordResults(pool, id, rows.map(r => ({ userId: r.user_id, place: r.finish_place ?? 1 })))
}

/** Shuffle players into as few tables as possible, sizes differing by at most one. */
async function seatRound(client: PoolClient, tournament: { id: string; template_id: string }, round: number, userIds: string[]): Promise<void> {
  const players = [...userIds]
  for (let i = players.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1)
    ;[players[i], players[j]] = [players[j]!, players[i]!]
  }
  const tableCount = Math.ceil(players.length / TABLE_SIZE)
  for (let table = 0; table < tableCount; table++) {
    const { rows: [child] } = await client.query<{ id: string }>(
      `INSERT INTO sngs (template_id, status, parent_id, round) VALUES ($1, 'starting', $2, $3) RETURNING id`,
      [tournament.template_id, tournament.id, round],
    )
    for (const userId of players.filter((_, i) => i % tableCount === table)) {
      await client.query(`INSERT INTO sng_registrations (sng_id, user_id) VALUES ($1, $2)`, [child!.id, userId])
    }
  }
}
