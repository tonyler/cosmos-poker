import crypto from 'node:crypto'
import type { Pool } from 'pg'
import { withSerializable } from '@poker/ledger'
import type { SngTemplate, Sng, SngRegistration, SngDetail, BlindLevelSpec, PayoutSpec, TournamentPhaseSpec, TournamentFormat } from './types.js'
import { SngError } from './types.js'

// ── Row mappers ───────────────────────────────────────────────────────────────

function rowToTemplate(row: any): SngTemplate {
  return {
    id: row.id,
    name: row.name,
    buyin_uatom: BigInt(row.buyin_uatom),
    fee_uatom: BigInt(row.fee_uatom),
    max_players: row.max_players,
    max_per_table: row.max_per_table ?? 6,
    starting_chips: row.starting_chips,
    blind_structure: row.blind_structure as BlindLevelSpec[],
    payout_structure: row.payout_structure as PayoutSpec[],
    active: row.active,
    created_at: row.created_at,
  }
}

function rowToSng(row: any): Sng {
  return {
    id: row.id,
    template_id: row.template_id,
    status: row.status,
    tournament_type: row.tournament_type ?? 'sng',
    prize_pool_uatom: BigInt(row.prize_pool_uatom),
    allow_bots: Boolean(row.allow_bots),
    current_blind_level: row.current_blind_level ?? 0,
    blind_level_started_at: row.blind_level_started_at ?? null,
    created_at: row.created_at,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    cancelled_at: row.cancelled_at ?? null,
    organizer_user_id: row.organizer_user_id ?? null,
    scheduled_start_at: row.scheduled_start_at ?? null,
    checkin_opens_at: row.checkin_opens_at ?? null,
    checkin_closes_at: row.checkin_closes_at ?? null,
    registration_closes_at: row.registration_closes_at ?? null,
    tournament_format: row.tournament_format ?? null,
    parent_tournament_id: row.parent_tournament_id ?? null,
    phase_index: row.phase_index ?? null,
  }
}

function rowToRegistration(row: any): SngRegistration {
  return {
    id: row.id,
    sng_id: row.sng_id,
    user_id: row.user_id,
    seat_index: row.seat_index ?? null,
    tournament_table_id: row.tournament_table_id ?? null,
    registered_at: row.registered_at,
    unregistered_at: row.unregistered_at ?? null,
    finish_place: row.finish_place ?? null,
    payout_uatom: row.payout_uatom != null ? BigInt(row.payout_uatom) : null,
    checked_in_at: row.checked_in_at ?? null,
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface CreateTemplateSpec {
  name: string
  buyin_uatom: bigint
  fee_uatom: bigint
  max_players: number
  /** Max players per physical table. Must be 2–6. Defaults to 6. */
  max_per_table?: number
  starting_chips: number
  blind_structure: BlindLevelSpec[]
  payout_structure: PayoutSpec[]
  /** Player-created templates are kept out of the default-template picker. */
  active?: boolean
}

export interface CreateScheduledTournamentSpec extends CreateTemplateSpec {
  organizerUserId: string
  scheduledStartAt: Date
  checkinOpensAt: Date
  checkinClosesAt: Date
  /** Defaults to check-in opening for backwards-compatible callers. */
  registrationClosesAt?: Date
  phases: TournamentPhaseSpec[]
}

/** A scheduled event is an organizer-owned parent. Its games are ordinary SNG
 * children, created only after the checked-in field is known. */
export async function createScheduledTournament(pool: Pool, spec: CreateScheduledTournamentSpec): Promise<Sng> {
  const registrationClosesAt = spec.registrationClosesAt ?? spec.checkinOpensAt
  if (registrationClosesAt > spec.checkinOpensAt || spec.checkinOpensAt > spec.checkinClosesAt || spec.checkinClosesAt > spec.scheduledStartAt) {
    throw new SngError('Registration must close before check-in, which must close by the scheduled start', 'INVALID_SCHEDULE')
  }
  if (spec.phases.length === 0 || spec.phases.at(-1)!.advanceCount !== 0) {
    throw new SngError('At least one phase is required and the final phase must advance 0 players', 'INVALID_PHASES')
  }
  // Validate the worst-case field all the way to a single final table before
  // accepting any money. Each preceding phase advances N from every table.
  let possiblePlayers = spec.max_players
  for (const phase of spec.phases) {
    if (!Number.isInteger(phase.maxPlayersPerTable) || phase.maxPlayersPerTable < 2 || phase.maxPlayersPerTable > 6 ||
      !Number.isInteger(phase.advanceCount) || phase.advanceCount < 0 || phase.advanceCount >= phase.maxPlayersPerTable) {
      throw new SngError('Each phase needs a table size of 2–9 and a valid advancement count', 'INVALID_PHASES')
    }
    if (phase.startsAt && Number.isNaN(phase.startsAt.getTime()) ||
      !Number.isInteger(phase.breakAfterMs ?? 0) || (phase.breakAfterMs ?? 0) < 0 || (phase.breakAfterMs ?? 0) > 86_400_000) {
      throw new SngError('Phase timing is invalid', 'INVALID_PHASES')
    }
    const tables = Math.ceil(possiblePlayers / phase.maxPlayersPerTable)
    if (phase.advanceCount === 0 && tables !== 1) {
      throw new SngError('The final phase must fit all possible finalists at one table', 'INVALID_PHASES')
    }
    possiblePlayers = tables * phase.advanceCount
  }
  const finalCapacity = spec.phases.at(-1)!.maxPlayersPerTable
  if (spec.payout_structure.some(p => p.place > finalCapacity)) {
    throw new SngError('Every paid place must be available at the final table', 'INVALID_PAYOUT_STRUCTURE')
  }
  const template = await createTemplate(pool, { ...spec, active: false, max_per_table: spec.phases[0]!.maxPlayersPerTable })
  const format: TournamentFormat = {
    version: 1,
    table: { maxPlayers: spec.max_players },
    phases: spec.phases.map(phase => ({
      maxPlayersPerTable: phase.maxPlayersPerTable,
      advanceCount: phase.advanceCount,
      breakAfterMs: phase.breakAfterMs ?? 0,
    })),
    payouts: spec.payout_structure,
  }
  const { rows: [row] } = await pool.query(
    `INSERT INTO sngs (template_id, status, tournament_type, organizer_user_id, scheduled_start_at, registration_closes_at, checkin_opens_at, checkin_closes_at, tournament_format)
     VALUES ($1, 'registering', 'event', $2, $3, $4, $5, $6, $7) RETURNING *`,
    [template.id, spec.organizerUserId, spec.scheduledStartAt, registrationClosesAt, spec.checkinOpensAt, spec.checkinClosesAt, JSON.stringify(format)],
  )
  for (const [index, phase] of spec.phases.entries()) {
    await pool.query(
      `INSERT INTO tournament_phases (tournament_id, phase_index, max_players_per_table, advance_count, starts_at, break_after_ms)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.id, index, phase.maxPlayersPerTable, phase.advanceCount, phase.startsAt ?? null, phase.breakAfterMs ?? 0],
    )
  }
  return rowToSng(row)
}

export async function checkIn(pool: Pool, tournamentId: string, userId: string, now = new Date()): Promise<void> {
  const result = await pool.query(
    `UPDATE sng_registrations r SET checked_in_at = $3
     FROM sngs s
     WHERE r.sng_id = $1 AND r.user_id = $2 AND r.unregistered_at IS NULL
       AND s.id = r.sng_id AND s.tournament_type = 'event' AND s.status = 'checkin'
       AND $3 >= s.checkin_opens_at AND $3 <= s.checkin_closes_at
     RETURNING r.id`,
    [tournamentId, userId, now],
  )
  if (result.rows.length === 0) throw new SngError('Check-in is not currently open for this tournament', 'CHECKIN_CLOSED')
}

export interface PhaseLaunch { childSngId: string }

function balancedGroups<T>(items: T[], maxPerTable: number): T[][] {
  const tables = Math.ceil(items.length / maxPerTable)
  return Array.from({ length: tables }, (_, i) => items.filter((_, index) => index % tables === i))
}

/** Advances event orchestration without ever touching a live poker table.
 *
 * Money becomes final at registration close. Check-in merely decides which of
 * those paid registrants will be assigned to the first phase. */
export async function processScheduledTournaments(pool: Pool, now = new Date()): Promise<PhaseLaunch[]> {
  const firstPhaseLaunches = await withSerializable(pool, async client => {
    // Registration close is the single financial boundary. Lock each event so
    // a scheduler retry cannot charge twice or change its published pool.
    const { rows: registrationDue } = await client.query<any>(
      `SELECT s.*, t.buyin_uatom, t.fee_uatom FROM sngs s
       JOIN sng_templates t ON t.id = s.template_id
       WHERE s.tournament_type = 'event' AND s.status = 'registering'
         AND s.registration_closes_at <= $1
       FOR UPDATE`, [now],
    )
    for (const event of registrationDue) {
      const { rows: registrations } = await client.query<any>(
        `SELECT user_id FROM sng_registrations
         WHERE sng_id = $1 AND unregistered_at IS NULL`, [event.id],
      )
      const buyin = BigInt(event.buyin_uatom)
      await client.query(
        `UPDATE sngs SET prize_pool_uatom = $2, status = 'checkin'
         WHERE id = $1`, [event.id, String(buyin * BigInt(registrations.length))],
      )
    }

    const { rows: due } = await client.query<any>(
      `SELECT s.*, t.buyin_uatom, t.fee_uatom FROM sngs s JOIN sng_templates t ON t.id = s.template_id
       WHERE s.tournament_type = 'event' AND s.status = 'checkin' AND s.checkin_closes_at <= $1
         AND COALESCE((SELECT p.starts_at FROM tournament_phases p WHERE p.tournament_id=s.id AND p.phase_index=0), s.scheduled_start_at) <= $1
       FOR UPDATE`, [now],
    )
    const launches: PhaseLaunch[] = []
    for (const event of due) {
      const { rows: entrants } = await client.query<any>(
        `SELECT user_id, checked_in_at FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`, [event.id],
      )
      // The prize pool was fixed at registration close. Do not alter it when
      // a player misses check-in: a no-show forfeits their already-paid entry.
      await client.query(`UPDATE sngs SET status = 'running', started_at = now() WHERE id = $1`, [event.id])
      const checkedIn = entrants.filter((r: any) => r.checked_in_at).map((r: any) => r.user_id)
      // A lone attendee wins the collected pool; zero attendees forfeit it to
      // the house. Settlement happens after this transaction commits.
      if (checkedIn.length < 2) { await client.query(`UPDATE sngs SET status = 'starting' WHERE id = $1`, [event.id]); continue }
      const { rows: [phase] } = await client.query<any>(`SELECT * FROM tournament_phases WHERE tournament_id = $1 AND phase_index = 0 FOR UPDATE`, [event.id])
      const shuffled = [...checkedIn].sort(() => crypto.randomBytes(4).readUInt32BE(0) - 0x80000000)
      const groups = balancedGroups(shuffled, phase.max_players_per_table)
      await client.query(`UPDATE tournament_phases SET status = 'running', started_at = now() WHERE id = $1`, [phase.id])
      for (const [tableIndex, group] of groups.entries()) {
        const { rows: [child] } = await client.query<any>(
          `INSERT INTO sngs (template_id,status,tournament_type,parent_tournament_id,phase_index)
           VALUES ($1,'starting','phase',$2,0) RETURNING id`, [event.template_id, event.id],
        )
        for (const [seatIndex, userId] of group.entries()) await client.query(
          `INSERT INTO sng_registrations (sng_id,user_id,seat_index) VALUES ($1,$2,$3)`, [child.id, userId, seatIndex],
        )
        await client.query(`INSERT INTO tournament_phase_tables (phase_id,child_sng_id,table_index) VALUES ($1,$2,$3)`, [phase.id, child.id, tableIndex])
        launches.push({ childSngId: child.id })
      }
    }
    return launches
  })
  await settleUnderfilledEvents(pool)
  return [...firstPhaseLaunches, ...await processTournamentPhases(pool)]
}

async function settleUnderfilledEvents(pool: Pool): Promise<void> {
  const { rows: events } = await pool.query<any>(
    `SELECT s.* FROM sngs s WHERE s.tournament_type = 'event' AND s.status = 'starting'
     AND NOT EXISTS (SELECT 1 FROM tournament_phases p WHERE p.tournament_id = s.id AND p.status IN ('running','completed'))`,
  )
  for (const event of events) {
    const { rows: regs } = await pool.query<any>(`SELECT user_id, checked_in_at FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL ORDER BY registered_at`, [event.id])
    const checked = regs.filter(r => r.checked_in_at)
    if (checked.length === 1) {
      await settleNoShowWinner(pool, event.id, checked[0]!.user_id)
    } else if (checked.length === 0) {
      const { rows: [template] } = await pool.query<any>(`SELECT t.buyin_uatom FROM sngs s JOIN sng_templates t ON t.id=s.template_id WHERE s.id=$1`, [event.id])
      const { rows: [house] } = await pool.query<any>(`SELECT id FROM users WHERE telegram_id = 0`)
      for (const reg of regs) await pool.query(
        `INSERT INTO ledger_entries (user_id,amount_uatom,reason,ref_type,ref_id,idempotency_key)
         VALUES ($1,$2,'buyin','sng_id',$3,$4) ON CONFLICT (idempotency_key) DO NOTHING`,
        [house.id, String(template.buyin_uatom), event.id, `buyin_pool:${event.id}:${reg.user_id}`],
      )
      await pool.query(`UPDATE sngs SET status = 'finished', finished_at = now() WHERE id = $1 AND status = 'starting'`, [event.id])
    }
  }
}

/** Settlement for exactly one check-in: that player receives the whole pool,
 * regardless of the normal multi-place payout template. */
async function settleNoShowWinner(pool: Pool, eventId: string, winnerId: string): Promise<void> {
  await withSerializable(pool, async client => {
    const { rows: [event] } = await client.query<any>(
      `SELECT s.*, t.buyin_uatom FROM sngs s JOIN sng_templates t ON t.id=s.template_id WHERE s.id=$1 FOR UPDATE`, [eventId],
    )
    if (!event || event.status !== 'starting') return
    const { rows: regs } = await client.query<any>(`SELECT user_id FROM sng_registrations WHERE sng_id=$1 AND unregistered_at IS NULL ORDER BY registered_at`, [eventId])
    const { rows: [house] } = await client.query<any>(`SELECT id FROM users WHERE telegram_id=0`)
    const poolAmount = BigInt(event.prize_pool_uatom)
    for (const reg of regs) await client.query(
      `INSERT INTO ledger_entries (user_id,amount_uatom,reason,ref_type,ref_id,idempotency_key)
       VALUES ($1,$2,'buyin','sng_id',$3,$4) ON CONFLICT (idempotency_key) DO NOTHING`,
      [house.id, String(event.buyin_uatom), eventId, `buyin_pool:${eventId}:${reg.user_id}`],
    )
    if (poolAmount > 0n) await client.query(
      `INSERT INTO ledger_entries (user_id,amount_uatom,reason,ref_type,ref_id,idempotency_key)
       VALUES ($1,$2,'payout','sng_id',$3,$4),($5,$6,'payout','sng_id',$3,$7)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [winnerId, String(poolAmount), eventId, `payout:${eventId}:${winnerId}`, house.id, String(-poolAmount), `payout_house:${eventId}:${winnerId}`],
    )
    let nextPlace = 2
    for (const reg of regs) {
      const place = reg.user_id === winnerId ? 1 : nextPlace++
      await client.query(
      `UPDATE sng_registrations SET finish_place=$3,payout_uatom=$4 WHERE sng_id=$1 AND user_id=$2`,
      [eventId, reg.user_id, place, reg.user_id === winnerId ? String(poolAmount) : '0'],
      )
    }
    await client.query(`UPDATE sngs SET status='finished',finished_at=now() WHERE id=$1`, [eventId])
  })
}

/** Starts the next configured phase once every table in the current phase has
 * settled. Final phases use the normal parent SNG payout transaction. */
async function processTournamentPhases(pool: Pool): Promise<PhaseLaunch[]> {
  const launches = await withSerializable(pool, async client => {
    const { rows: phases } = await client.query<any>(
      `SELECT p.*, s.template_id, s.id AS tournament_id
       FROM tournament_phases p JOIN sngs s ON s.id = p.tournament_id
       WHERE p.status = 'running' FOR UPDATE`,
    )
    const launches: PhaseLaunch[] = []
    for (const phase of phases) {
      const { rows: tableRows } = await client.query<any>(
        `SELECT pt.child_sng_id, child.status FROM tournament_phase_tables pt
         JOIN sngs child ON child.id = pt.child_sng_id WHERE pt.phase_id = $1`, [phase.id],
      )
      if (tableRows.length === 0 || tableRows.some(t => t.status !== 'finished')) continue

      if (phase.advance_count === 0) {
        await client.query(`UPDATE tournament_phases SET status = 'completed', completed_at = now() WHERE id = $1`, [phase.id])
        if (tableRows.length !== 1) {
          await client.query(`UPDATE sngs SET status = 'needs_review' WHERE id = $1`, [phase.tournament_id])
          continue
        }
        const finalId = tableRows[0]!.child_sng_id
        const { rows: finalists } = await client.query<any>(
          `SELECT user_id, finish_place FROM sng_registrations WHERE sng_id = $1 ORDER BY finish_place`, [finalId],
        )
        const finalSet = new Set(finalists.map(r => r.user_id))
        const { rows: others } = await client.query<any>(
          `SELECT user_id FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL AND NOT (user_id = ANY($2::uuid[])) ORDER BY registered_at`,
          [phase.tournament_id, [...finalSet]],
        )
        const placements = [
          ...finalists.map(r => ({ userId: r.user_id, place: Number(r.finish_place) })),
          ...others.map((r, i) => ({ userId: r.user_id, place: finalists.length + i + 1 })),
        ]
        // Parent settlement is deliberately done after this transaction commits;
        // recordResults takes its own serializable lock on the parent row.
        await client.query(`UPDATE sngs SET status = 'starting' WHERE id = $1`, [phase.tournament_id])
        await client.query(`UPDATE tournament_phases SET completed_at = now() WHERE id = $1`, [phase.id])
        continue
      }

      const { rows: advancing } = await client.query<any>(
        `SELECT r.user_id FROM tournament_phase_tables pt
         JOIN sng_registrations r ON r.sng_id = pt.child_sng_id
         WHERE pt.phase_id = $1 AND r.finish_place <= $2 ORDER BY pt.table_index, r.finish_place`,
        [phase.id, phase.advance_count],
      )
      const { rows: [next] } = await client.query<any>(
        `SELECT * FROM tournament_phases WHERE tournament_id = $1 AND phase_index = $2 FOR UPDATE`,
        [phase.tournament_id, Number(phase.phase_index) + 1],
      )
      if (!next || advancing.length < 2 || (next.advance_count === 0 && advancing.length > next.max_players_per_table)) {
        await client.query(`UPDATE sngs SET status = 'needs_review' WHERE id = $1`, [phase.tournament_id])
        continue
      }
      if (!phase.completed_at) {
        await client.query(`UPDATE tournament_phases SET completed_at = now() WHERE id = $1 AND completed_at IS NULL`, [phase.id])
      }
      const phaseEndedAt = phase.completed_at ? new Date(phase.completed_at).getTime() : Date.now()
      const relativeStart = phaseEndedAt + Number(phase.break_after_ms ?? 0)
      const absoluteStart = next.starts_at ? new Date(next.starts_at).getTime() : 0
      if (Math.max(relativeStart, absoluteStart) > Date.now()) continue
      await client.query(`UPDATE tournament_phases SET status = 'completed', completed_at = now() WHERE id = $1`, [phase.id])
      const shuffled = advancing.map(r => r.user_id).sort(() => crypto.randomBytes(4).readUInt32BE(0) - 0x80000000)
      const groups = balancedGroups(shuffled, next.max_players_per_table)
      await client.query(`UPDATE tournament_phases SET status = 'running', started_at = now() WHERE id = $1`, [next.id])
      for (const [tableIndex, group] of groups.entries()) {
        const { rows: [child] } = await client.query<any>(
          `INSERT INTO sngs (template_id,status,tournament_type,parent_tournament_id,phase_index)
           VALUES ($1,'starting','phase',$2,$3) RETURNING id`, [phase.template_id, phase.tournament_id, next.phase_index],
        )
        for (const [seatIndex, userId] of group.entries()) await client.query(
          `INSERT INTO sng_registrations (sng_id,user_id,seat_index) VALUES ($1,$2,$3)`, [child.id, userId, seatIndex],
        )
        await client.query(`INSERT INTO tournament_phase_tables (phase_id,child_sng_id,table_index) VALUES ($1,$2,$3)`, [next.id, child.id, tableIndex])
        launches.push({ childSngId: child.id })
      }
    }
    return launches
  })
  await settleFinals(pool)
  return launches
}

async function settleFinals(pool: Pool): Promise<void> {
  const { rows } = await pool.query<any>(
    `SELECT p.id AS phase_id, p.tournament_id, pt.child_sng_id
     FROM tournament_phases p
     JOIN tournament_phase_tables pt ON pt.phase_id = p.id
     JOIN sngs parent ON parent.id = p.tournament_id
     WHERE p.status = 'completed' AND p.advance_count = 0 AND parent.status = 'starting'`,
  )
  for (const row of rows) {
    const { rows: finalists } = await pool.query<any>(`SELECT user_id, finish_place FROM sng_registrations WHERE sng_id = $1 ORDER BY finish_place`, [row.child_sng_id])
    const finalSet = finalists.map(r => r.user_id)
    const { rows: others } = await pool.query<any>(
      `SELECT user_id FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL AND NOT (user_id = ANY($2::uuid[])) ORDER BY registered_at`,
      [row.tournament_id, finalSet],
    )
    const placements = [...finalists.map(r => ({ userId: r.user_id, place: Number(r.finish_place) })), ...others.map((r, i) => ({ userId: r.user_id, place: finalists.length + i + 1 }))]
    // Parent must be running for the standard settlement function.
    await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1 AND status = 'starting'`, [row.tournament_id])
    await recordResults(pool, row.tournament_id, placements)
  }
}

export async function createTemplate(pool: Pool, spec: CreateTemplateSpec): Promise<SngTemplate> {
  if (!spec.name.trim()) {
    throw new SngError('Template name is required', 'INVALID_TEMPLATE')
  }
  if (spec.buyin_uatom < 0n || spec.fee_uatom < 0n) {
    throw new SngError('Buy-in and fee cannot be negative', 'INVALID_TEMPLATE')
  }
  if (!Number.isSafeInteger(spec.max_players) || spec.max_players < 2 || spec.max_players > 60) {
    throw new SngError('max_players must be an integer between 2 and 60', 'INVALID_TEMPLATE')
  }
  const maxPerTable = spec.max_per_table ?? 6
  if (!Number.isSafeInteger(maxPerTable) || maxPerTable < 2 || maxPerTable > 6) {
    throw new SngError('max_per_table must be an integer between 2 and 6', 'INVALID_TEMPLATE')
  }
  if (!Number.isSafeInteger(spec.starting_chips) || spec.starting_chips <= 0) {
    throw new SngError('starting_chips must be a positive integer', 'INVALID_TEMPLATE')
  }
  if (spec.blind_structure.length === 0) {
    throw new SngError('blind_structure must contain at least one level', 'INVALID_TEMPLATE')
  }
  for (const [index, level] of spec.blind_structure.entries()) {
    if (
      !Number.isSafeInteger(level.level) || level.level !== index ||
      !Number.isSafeInteger(level.smallBlind) || level.smallBlind <= 0 ||
      !Number.isSafeInteger(level.bigBlind) || level.bigBlind < level.smallBlind ||
      !Number.isSafeInteger(level.ante) || level.ante < 0 ||
      !Number.isSafeInteger(level.durationMs) || level.durationMs <= 0
    ) {
      throw new SngError(`Invalid blind level at index ${index}`, 'INVALID_TEMPLATE')
    }
  }
  if (spec.payout_structure.length === 0) {
    throw new SngError('payout_structure must contain at least one payout', 'INVALID_PAYOUT_STRUCTURE')
  }
  const payoutPlaces = new Set<number>()
  for (const payout of spec.payout_structure) {
    if (
      !Number.isSafeInteger(payout.place) || payout.place < 1 || payout.place > spec.max_players ||
      !Number.isSafeInteger(payout.pctBps) || payout.pctBps <= 0 ||
      payoutPlaces.has(payout.place)
    ) {
      throw new SngError('Payout places must be unique positive placements with positive integer bps', 'INVALID_PAYOUT_STRUCTURE')
    }
    payoutPlaces.add(payout.place)
  }
  const totalBps = spec.payout_structure.reduce((sum, p) => sum + p.pctBps, 0)
  if (totalBps !== 10000) {
    throw new SngError(
      `payout_structure must sum to 10000 bps, got ${totalBps}`,
      'INVALID_PAYOUT_STRUCTURE',
    )
  }

  const { rows } = await pool.query(
    `INSERT INTO sng_templates
       (name, buyin_uatom, fee_uatom, max_players, max_per_table, starting_chips, blind_structure, payout_structure, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      spec.name,
      String(spec.buyin_uatom),
      String(spec.fee_uatom),
      spec.max_players,
      maxPerTable,
      spec.starting_chips,
      JSON.stringify(spec.blind_structure),
      JSON.stringify(spec.payout_structure),
      spec.active ?? true,
    ],
  )
  return rowToTemplate(rows[0])
}

export async function createSng(
  pool: Pool,
  templateId: string,
  opts: { allowBots?: boolean; tournamentType?: 'sng' | 'event' | 'phase' } = {},
): Promise<Sng> {
  const { rows } = await pool.query(
    `INSERT INTO sngs (template_id, status, allow_bots, tournament_type)
     VALUES ($1, 'registering', $2, $3) RETURNING *`,
    [templateId, opts.allowBots ?? false, opts.tournamentType ?? 'sng'],
  )
  return rowToSng(rows[0])
}

/** Record a bust as it happens so the player may join a new table. */
export async function markEliminated(pool: Pool, sngId: string, userId: string, place: number): Promise<void> {
  await pool.query(
    `UPDATE sng_registrations SET finish_place = $3
     WHERE sng_id = $1 AND user_id = $2 AND finish_place IS NULL`,
    [sngId, userId, place],
  )
}

/** Create a table from the current active rules with a creator-selected buy-in.
 * Custom templates are inactive so they never become the next table's default. */
export async function createSngWithBuyIn(
  pool: Pool,
  buyinUatom: bigint,
  opts: { allowBots?: boolean; maxPlayers?: number } = {},
): Promise<Sng> {
  if (buyinUatom < 0n) throw new SngError('Buy-in cannot be negative', 'INVALID_BUYIN')
  if (opts.allowBots && buyinUatom !== 0n) {
    throw new SngError('Bots are available only at free tables', 'BOTS_REQUIRE_FREE_TABLE')
  }
  if (opts.maxPlayers !== undefined && (!Number.isSafeInteger(opts.maxPlayers) || opts.maxPlayers < 2 || opts.maxPlayers > 6)) {
    throw new SngError('maxPlayers must be between 2 and 6', 'INVALID_MAX_PLAYERS')
  }

  // The active template is administrator-owned production configuration.
  // Clone it exactly instead of running it through createTemplate again: older
  // installations may have a valid-for-their-engine blind-level numbering
  // convention that is stricter than the current authoring validator.
  // Only the player-supplied amount is changed here, and it is validated above.
  const { rows } = await pool.query(
    `INSERT INTO sng_templates
       (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure, payout_structure, active)
     SELECT $1, $2, 0, COALESCE($3, max_players), starting_chips, blind_structure, payout_structure, false
       FROM sng_templates
      WHERE active = true
      ORDER BY created_at DESC
      LIMIT 1
     RETURNING *`,
    [
      buyinUatom === 0n ? 'Free table' : `Player table (${buyinUatom.toString()} uatom)`,
      buyinUatom.toString(),
      opts.maxPlayers ?? null,
    ],
  )
  if (!rows[0]) throw new SngError('No template configured', 'NO_TEMPLATE')
  const template = rowToTemplate(rows[0])
  return createSng(pool, template.id, opts)
}

export async function register(
  pool: Pool,
  sngId: string,
  userId: string,
  opts: { skipBalanceCheck?: boolean } = {},
): Promise<{ started: boolean }> {
  return withSerializable(pool, async (client) => {
    // Serialize registrations per user as well as per SNG. Without this a
    // sufficiently funded player can join two tables concurrently and end up
    // playing both when they fill at the same time.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [userId])

    // 1. Lock the sng row
    const { rows: sngRows } = await client.query(
      'SELECT * FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    const sng = sngRows[0]

    // 2. Assert status = 'registering'
    if (!sng || sng.status !== 'registering') {
      throw new SngError('Not open for registration', 'NOT_REGISTERING')
    }
    if (sng.tournament_type === 'event' && sng.registration_closes_at && new Date(sng.registration_closes_at).getTime() <= Date.now()) {
      throw new SngError('Tournament registration has closed', 'REGISTRATION_CLOSED')
    }

    // Enforce one pending or live tournament per player. This belongs in the
    // transaction, rather than only in the HTTP route, so concurrent requests
    // and non-HTTP callers cannot bypass it.
    const { rows: activeElsewhere } = await client.query(
      `SELECT 1
       FROM sng_registrations r
       JOIN sngs existing_sng ON existing_sng.id = r.sng_id
       WHERE r.user_id = $1
         AND r.sng_id <> $2
         AND r.unregistered_at IS NULL
         AND (existing_sng.status IN ('registering', 'starting')
           OR (existing_sng.status = 'checkin')
           OR (existing_sng.status = 'running' AND r.finish_place IS NULL))
       LIMIT 1`,
      [userId, sngId],
    )
    if (activeElsewhere.length > 0) {
      throw new SngError('You already have an active table', 'ACTIVE_TABLE')
    }

    // 3. Get template
    const { rows: templateRows } = await client.query(
      'SELECT * FROM sng_templates WHERE id = $1',
      [sng.template_id],
    )
    const template = templateRows[0]

    // 4. Assert not already actively registered
    const { rows: existing } = await client.query(
      'SELECT id FROM sng_registrations WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL',
      [sngId, userId],
    )
    if (existing.length > 0) {
      throw new SngError('Already registered', 'ALREADY_REGISTERED')
    }

    const { rows: [{ count: existingCount }] } = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`, [sngId],
    )
    if (Number(existingCount) >= Number(template.max_players)) {
      throw new SngError('Tournament is full', 'TOURNAMENT_FULL')
    }

    // 5. Check available balance within the serializable tx. Existing open
    // registrations reserve their buy-in, but no funds move until game start.
    const buyin = BigInt(template.buyin_uatom)
    const fee = BigInt(template.fee_uatom)
    const total = buyin + fee

    const { rows: [balRow] } = await client.query<{ available: bigint }>(
      `SELECT
         COALESCE((SELECT SUM(amount_uatom) FROM ledger_entries WHERE user_id = $1), 0)::bigint
         - COALESCE((
           SELECT SUM(t.buyin_uatom + t.fee_uatom)
           FROM sng_registrations r
           JOIN sngs rs ON rs.id = r.sng_id
           JOIN sng_templates t ON t.id = rs.template_id
           WHERE r.user_id = $1 AND r.unregistered_at IS NULL AND rs.status IN ('registering', 'checkin')
             -- Event entries are paid immediately; ordinary SNG entries are
             -- reservations until their table fills.
             AND rs.tournament_type <> 'event'
         ), 0)::bigint AS available`,
      [userId],
    )
    if (!opts.skipBalanceCheck && BigInt(balRow.available) < total) {
      throw new SngError('Insufficient balance', 'INSUFFICIENT_BALANCE')
    }

    // 6. Insert registration. This is a reservation, not a ledger debit.
    await client.query(
      `INSERT INTO sng_registrations (sng_id, user_id) VALUES ($1, $2)`,
      [sngId, userId],
    )

    const { rows: [{ count }] } = await client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
      [sngId],
    )

    // An event entry is an immediate purchase, distinct from check-in. It is
    // refundable only while registration remains open; the scheduler later
    // freezes the paid field and its prize pool at registration close.
    if (sng.tournament_type === 'event') {
      if (!opts.skipBalanceCheck && total > 0n) {
        const { rows: [house] } = await client.query<{ id: string }>(`SELECT id FROM users WHERE telegram_id = 0`)
        await client.query(
          `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1,$2,'buyin','sng_id',$3,$4),($5,$6,'entry_fee','sng_id',$3,$7)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [userId, String(-total), sngId, `buyin:${sngId}:${userId}`, house.id, String(fee), `entry_fee:${sngId}:${userId}`],
        )
      }
      return { started: false }
    }

    // 7. Charge every reserved player atomically when the table fills.
    if (Number(count) === template.max_players) {
      const { rows: regs } = await client.query<{ user_id: string }>(
        `SELECT user_id FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
        [sngId],
      )
      // ponytail: free-play mode skips all ledger debits/credits — no real money moves
      if (!opts.skipBalanceCheck && total > 0n) {
        const { rows: [houseRow] } = await client.query<{ id: string }>(
          `SELECT id FROM users WHERE telegram_id = 0`,
        )
        for (const reg of regs) {
          await client.query(
            `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'buyin', 'sng_id', $3, $4),
                    ($5, $6, 'entry_fee', 'sng_id', $3, $7)`,
            [reg.user_id, String(-total), sngId, `buyin:${sngId}:${reg.user_id}`, houseRow.id, String(fee), `entry_fee:${sngId}:${reg.user_id}`],
          )
        }
      }
      await client.query(
        `UPDATE sngs SET prize_pool_uatom = $2, status = 'starting', started_at = now() WHERE id = $1`,
        // Free-play: prize pool is 0 (no real money, no payouts)
        [sngId, opts.skipBalanceCheck ? '0' : String(buyin * BigInt(regs.length))],
      )
      return { started: true }
    }
    return { started: false }
  })
}

export async function unregister(pool: Pool, sngId: string, userId: string): Promise<void> {
  await withSerializable(pool, async (client) => {
    // Lock the sng row
    const { rows: sngRows } = await client.query(
      'SELECT * FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    const sng = sngRows[0]

    if (!sng || sng.status !== 'registering') {
      throw new SngError('Not open for unregistration', 'NOT_REGISTERING')
    }
    if (sng.tournament_type === 'event' && sng.registration_closes_at && new Date(sng.registration_closes_at).getTime() <= Date.now()) {
      throw new SngError('Tournament registration has closed', 'REGISTRATION_CLOSED')
    }

    // Assert user is registered and active (unregistered_at IS NULL) with no seat
    const { rows: regRows } = await client.query(
      `SELECT * FROM sng_registrations
       WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL`,
      [sngId, userId],
    )
    if (regRows.length === 0) {
      throw new SngError('Not registered', 'NOT_REGISTERED')
    }
    const reg = regRows[0]
    if (reg.seat_index != null) {
      throw new SngError('Cannot unregister after seat assignment', 'SEAT_ASSIGNED')
    }

    // Event entries are paid immediately. Leaving before registration closes
    // restores the entry and fee; after close this route is unavailable.
    if (sng.tournament_type === 'event') {
      const { rows: [template] } = await client.query(`SELECT buyin_uatom, fee_uatom FROM sng_templates WHERE id = $1`, [sng.template_id])
      const total = BigInt(template.buyin_uatom) + BigInt(template.fee_uatom)
      if (total > 0n) {
        const { rows: [house] } = await client.query<{ id: string }>(`SELECT id FROM users WHERE telegram_id = 0`)
        await client.query(
          `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1,$2,'adjustment','sng_id',$3,$4),($5,$6,'adjustment','sng_id',$3,$7)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [userId, String(total), sngId, `unregister_refund:${sngId}:${userId}`, house.id, String(-BigInt(template.fee_uatom)), `unregister_fee_refund:${sngId}:${userId}`],
        )
      }
    }

    // Mark registration as unregistered (audit trail preserved)
    await client.query(
      `UPDATE sng_registrations SET unregistered_at = now() WHERE id = $1`,
      [reg.id],
    )

    // Cancel the table if it's now empty
    const { rows: [{ count }] } = await client.query(
      `SELECT COUNT(*) AS count FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
      [sngId],
    )
    if (Number(count) === 0) {
      await client.query(`UPDATE sngs SET status = 'cancelled' WHERE id = $1`, [sngId])
    }
  })
}

export async function cancelSng(pool: Pool, sngId: string, reason?: string, force = false): Promise<void> {
  await withSerializable(pool, async (client) => {
    // Lock the sng row
    const { rows: sngRows } = await client.query(
      'SELECT * FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    const sng = sngRows[0]
    if (!sng) throw new SngError('SNG not found', 'NOT_FOUND')

    // Idempotent: already cancelled
    if (sng.status === 'cancelled') return

    // ponytail: force=true allows disaster-recovery cancellation of running/needs_review SNGs
    if (!force && sng.status !== 'registering' && sng.status !== 'checkin' && sng.status !== 'starting') {
      throw new SngError('Cannot cancel SNG in current status', 'INVALID_STATUS')
    }

    // Get template for amounts
    const { rows: templateRows } = await client.query(
      'SELECT * FROM sng_templates WHERE id = $1',
      [sng.template_id],
    )
    const template = templateRows[0]
    const buyin = BigInt(template.buyin_uatom)
    const fee = BigInt(template.fee_uatom)
    const total = buyin + fee

    // Get house id
    const { rows: [houseRow] } = await client.query(
      `SELECT id FROM users WHERE telegram_id = 0`,
    )
    const houseId = houseRow.id

    // Find all active registrations
    const { rows: regs } = await client.query(
      `SELECT * FROM sng_registrations
       WHERE sng_id = $1 AND unregistered_at IS NULL`,
      [sngId],
    )

    // Registrations in the open state are reservations only, so there is
    // nothing to refund. Starting/running recovery cancellations have already
    // charged entrants and must be compensated.
    for (const reg of regs) {
      const uid = reg.user_id

      if (sng.status === 'registering' && sng.tournament_type !== 'event') {
        await client.query(
          `UPDATE sng_registrations SET unregistered_at = now() WHERE id = $1`,
          [reg.id],
        )
        continue
      }

      // Check idempotency — skip if already refunded
      const { rows: existingRefund } = await client.query(
        `SELECT id FROM ledger_entries WHERE idempotency_key = $1`,
        [`cancel_refund:${sngId}:${uid}`],
      )
      if (existingRefund.length > 0) continue

      await client.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
         VALUES ($1, $2, 'adjustment', 'sng_id', $3, $4)`,
        [uid, String(total), sngId, `cancel_refund:${sngId}:${uid}`],
      )
      await client.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
         VALUES ($1, $2, 'adjustment', 'sng_id', $3, $4)`,
        [houseId, String(-fee), sngId, `cancel_fee_refund:${sngId}:${uid}`],
      )

      await client.query(
        `UPDATE sng_registrations SET unregistered_at = now() WHERE id = $1`,
        [reg.id],
      )
    }

    // Set status to cancelled
    await client.query(
      `UPDATE sngs SET status = 'cancelled', cancelled_at = now() WHERE id = $1`,
      [sngId],
    )
  })
}

/** Fisher-Yates shuffle using crypto.randomBytes */
function shuffleArray<T>(arr: T[]): T[] {
  const result = [...arr]
  for (let i = result.length - 1; i > 0; i--) {
    const randBuf = crypto.randomBytes(4)
    const randVal = randBuf.readUInt32BE(0)
    const j = randVal % (i + 1)
    const tmp = result[i]
    result[i] = result[j]!
    result[j] = tmp!
  }
  return result
}

export async function assignSeats(pool: Pool, sngId: string): Promise<SngRegistration[]> {
  return withSerializable(pool, async (client) => {
    // Lock the sng row
    const { rows: sngRows } = await client.query(
      'SELECT * FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    const sng = sngRows[0]
    if (!sng) throw new SngError('SNG not found', 'NOT_FOUND')

    // Idempotent: if seats already assigned, return existing (works for both 'starting' and 'running')
    const { rows: alreadyAssigned } = await client.query(
      `SELECT * FROM sng_registrations
       WHERE sng_id = $1 AND seat_index IS NOT NULL AND unregistered_at IS NULL
       ORDER BY seat_index`,
      [sngId],
    )
    if (alreadyAssigned.length > 0) {
      // Tournament orchestration assigns a balanced batch of seats before the
      // gateway launches each child SNG. Treat that as a normal seat assignment
      // and complete the same starting → running transition exactly once.
      if (sng.status === 'starting') {
        await client.query(`UPDATE sngs SET status = 'running' WHERE id = $1`, [sngId])
      }
      return alreadyAssigned.map(rowToRegistration)
    }

    if (sng.status !== 'starting') {
      throw new SngError('SNG is not in starting status', 'NOT_STARTING')
    }

    // Fetch all active registrations
    const { rows: regs } = await client.query(
      `SELECT * FROM sng_registrations
       WHERE sng_id = $1 AND unregistered_at IS NULL`,
      [sngId],
    )

    // Shuffle and assign seats
    const shuffled = shuffleArray(regs)
    const assigned: SngRegistration[] = []

    for (let i = 0; i < shuffled.length; i++) {
      const reg = shuffled[i]!
      await client.query(
        `UPDATE sng_registrations SET seat_index = $2 WHERE id = $1 RETURNING *`,
        [reg.id, i],
      )
      assigned.push(rowToRegistration({ ...reg, seat_index: i }))
    }

    // Transition to 'running'
    await client.query(
      `UPDATE sngs SET status = 'running' WHERE id = $1`,
      [sngId],
    )

    return assigned
  })
}

export async function recordResults(
  pool: Pool,
  sngId: string,
  placements: { userId: string; place: number }[],
): Promise<void> {
  // Load the SNG
  const { rows: sngRows } = await pool.query(
    'SELECT * FROM sngs WHERE id = $1',
    [sngId],
  )
  const sng = sngRows[0]
  if (!sng) throw new SngError('SNG not found', 'NOT_FOUND')

  // Idempotent: already finished
  if (sng.status === 'finished') return

  // Load template
  const { rows: templateRows } = await pool.query(
    'SELECT * FROM sng_templates WHERE id = $1',
    [sng.template_id],
  )
  const template = templateRows[0]
  const payoutStructure = template.payout_structure as PayoutSpec[]
  const buyin = BigInt(template.buyin_uatom)

  // Load active registrations
  const { rows: regRows } = await pool.query(
    `SELECT * FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
    [sngId],
  )
  const registrantUserIds = new Set(regRows.map((r: any) => r.user_id))

  // Validate placements
  const placementUserIds = new Set(placements.map((p) => p.userId))
  if (placements.length !== registrantUserIds.size || placementUserIds.size !== placements.length) {
    throw new SngError('Placements must contain each registered user exactly once', 'INVALID_PLACEMENTS')
  }
  for (const uid of registrantUserIds) {
    if (!placementUserIds.has(uid)) {
      throw new SngError(`Missing placement for user ${uid}`, 'INVALID_PLACEMENTS')
    }
  }
  for (const uid of placementUserIds) {
    if (!registrantUserIds.has(uid)) {
      throw new SngError(`Unknown user in placements: ${uid}`, 'INVALID_PLACEMENTS')
    }
  }

  const places = placements.map((p) => p.place).sort((a, b) => a - b)
  for (let i = 0; i < places.length; i++) {
    if (places[i] !== i + 1) {
      throw new SngError('Places must be 1..n with no gaps or duplicates', 'INVALID_PLACEMENTS')
    }
  }

  const prizePool = BigInt(sng.prize_pool_uatom)

  // Compute payouts
  const payouts = new Map<string, bigint>()
  let totalPayout = 0n

  for (const spec of payoutStructure) {
    const player = placements.find((p) => p.place === spec.place)
    if (!player) continue
    const rawPayout = (prizePool * BigInt(spec.pctBps)) / 10000n
    payouts.set(player.userId, rawPayout)
    totalPayout += rawPayout
  }

  const remainder = prizePool - totalPayout
  const firstPlace = placements.find((p) => p.place === 1)
  if (firstPlace && remainder > 0n) {
    payouts.set(firstPlace.userId, (payouts.get(firstPlace.userId) ?? 0n) + remainder)
  }

  const finalTotal = [...payouts.values()].reduce((a, b) => a + b, 0n)
  if (finalTotal !== prizePool) {
    throw new Error(`Payout sum ${finalTotal} !== prize pool ${prizePool}`)
  }

  // Get house id
  const { rows: [houseRow] } = await pool.query(
    `SELECT id FROM users WHERE telegram_id = 0`,
  )
  const houseId = houseRow.id

  // Post all payouts in one SERIALIZABLE transaction
  await withSerializable(pool, async (client) => {
    // Re-check idempotency: if already finished, skip
    const { rows: [freshSng] } = await client.query(
      'SELECT status FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    if (freshSng.status === 'finished') return
    if (freshSng.status !== 'running') {
      throw new SngError('Cannot record results unless SNG is running', 'INVALID_STATUS')
    }

    // Credit house for the buyin portion of each registrant's payment.
    // During registration, only the fee was credited to house (off-ledger prize pool).
    // This settles that off-ledger amount back into the ledger so the books balance.
    // ponytail: buyin_pool entries make register + recordResults sum to zero net
    // Skip entirely in free-play mode (prizePool=0 means no real money was collected)
    if (prizePool > 0n) {
      for (const reg of regRows) {
        await client.query(
          `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'buyin', 'sng_id', $3, $4)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [houseId, String(buyin), sngId, `buyin_pool:${sngId}:${reg.user_id}`],
        )
      }
    }

    if (prizePool > 0n) {
      for (const [uid, amount] of payouts) {
        const idemKey = `payout:${sngId}:${uid}`
        await client.query(
          `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'payout', 'sng_id', $3, $4)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [uid, String(amount), sngId, idemKey],
        )
        // House pays out
        await client.query(
          `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'payout', 'sng_id', $3, $4)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [houseId, String(-amount), sngId, `payout_house:${sngId}:${uid}`],
        )
      }
    }

    // Update registrations with finish_place and payout_uatom
    for (const { userId, place } of placements) {
      const payout = payouts.get(userId) ?? 0n
      await client.query(
        `UPDATE sng_registrations
         SET finish_place = $3, payout_uatom = $4
         WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL`,
        [sngId, userId, place, String(payout)],
      )
    }

    // Transition to finished
    await client.query(
      `UPDATE sngs SET status = 'finished', finished_at = now() WHERE id = $1`,
      [sngId],
    )
  })
}

// ── Room registry lifecycle ───────────────────────────────────────────────────

/** Persist the room_registry row before the in-memory room is created.
 *  This is the crash-recovery anchor: if the process dies before the first
 *  snapshot, recoverRooms() can still detect the intent. */
export async function registerRoom(
  pool: Pool, tableId: string, sngId: string, config: object,
  tournamentType: 'sng' | 'phase' = 'sng',
): Promise<void> {
  await pool.query(
    `INSERT INTO room_registry (table_id, sng_id, table_config, tournament_type)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (table_id) DO NOTHING`,
    [tableId, sngId, JSON.stringify(config), tournamentType],
  )
}

export async function completeRoom(pool: Pool, tableId: string): Promise<void> {
  await pool.query(
    `UPDATE room_registry SET status = 'finished', updated_at = now() WHERE table_id = $1`,
    [tableId],
  )
}

export async function failRoom(pool: Pool, tableId: string): Promise<void> {
  await pool.query(
    `UPDATE room_registry SET status = 'needs_review', updated_at = now() WHERE table_id = $1`,
    [tableId],
  )
}

export async function listOpenSngs(pool: Pool): Promise<SngDetail[]> {
  const { rows: sngRows } = await pool.query(
    `SELECT s.*, t.id AS t_id, t.name AS t_name, t.buyin_uatom AS t_buyin_uatom,
            t.fee_uatom AS t_fee_uatom, t.max_players AS t_max_players,
            t.max_per_table AS t_max_per_table,
            t.starting_chips AS t_starting_chips, t.blind_structure AS t_blind_structure,
            t.payout_structure AS t_payout_structure, t.active AS t_active,
            t.created_at AS t_created_at,
            COUNT(r.id) FILTER (WHERE r.unregistered_at IS NULL)::int AS registrant_count
     FROM sngs s
     JOIN sng_templates t ON t.id = s.template_id
     LEFT JOIN sng_registrations r ON r.sng_id = s.id
     WHERE s.status = 'registering' OR (s.tournament_type = 'event' AND s.status = 'checkin')
     GROUP BY s.id, t.id
     ORDER BY s.created_at DESC`,
  )

  const results: SngDetail[] = []
  for (const row of sngRows) {
    const sng = rowToSng(row)
    const template = rowToTemplate({
      id: row.t_id,
      name: row.t_name,
      buyin_uatom: row.t_buyin_uatom,
      fee_uatom: row.t_fee_uatom,
      max_players: row.t_max_players,
      max_per_table: row.t_max_per_table,
      starting_chips: row.t_starting_chips,
      blind_structure: row.t_blind_structure,
      payout_structure: row.t_payout_structure,
      active: row.t_active,
      created_at: row.t_created_at,
    })

    // Fetch registrations separately
    const { rows: regRows } = await pool.query(
      `SELECT * FROM sng_registrations WHERE sng_id = $1 ORDER BY registered_at`,
      [sng.id],
    )

    results.push({
      ...sng,
      template,
      registrations: regRows.map(rowToRegistration),
      registrant_count: row.registrant_count,
    })
  }

  return results
}

/**
 * Remove abandoned lobbies that were created without a player ever joining.
 *
 * We mark them cancelled instead of deleting their database rows, preserving
 * the audit trail while making them disappear from the public lobby. The grace
 * period avoids racing the normal create-then-register flow.
 */
export async function cancelEmptySngs(pool: Pool, gracePeriodMs = 60_000): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE sngs s
     SET status = 'cancelled', cancelled_at = now()
     WHERE s.status = 'registering'
       AND s.created_at < now() - ($1 * interval '1 millisecond')
       AND NOT EXISTS (
         SELECT 1 FROM sng_registrations r
         WHERE r.sng_id = s.id AND r.unregistered_at IS NULL
       )
     RETURNING s.id`,
    [gracePeriodMs],
  )
  return rows.map(row => row.id)
}

export async function getSng(pool: Pool, sngId: string): Promise<SngDetail | null> {
  const { rows: sngRows } = await pool.query(
    `SELECT s.*, t.id AS t_id, t.name AS t_name, t.buyin_uatom AS t_buyin_uatom,
            t.fee_uatom AS t_fee_uatom, t.max_players AS t_max_players,
            t.max_per_table AS t_max_per_table,
            t.starting_chips AS t_starting_chips, t.blind_structure AS t_blind_structure,
            t.payout_structure AS t_payout_structure, t.active AS t_active,
            t.created_at AS t_created_at
     FROM sngs s
     JOIN sng_templates t ON t.id = s.template_id
     WHERE s.id = $1`,
    [sngId],
  )

  if (sngRows.length === 0) return null
  const row = sngRows[0]

  const sng = rowToSng(row)
  const template = rowToTemplate({
    id: row.t_id,
    name: row.t_name,
    buyin_uatom: row.t_buyin_uatom,
    fee_uatom: row.t_fee_uatom,
    max_players: row.t_max_players,
    max_per_table: row.t_max_per_table,
    starting_chips: row.t_starting_chips,
    blind_structure: row.t_blind_structure,
    payout_structure: row.t_payout_structure,
    active: row.t_active,
    created_at: row.t_created_at,
  })

  const { rows: regRows } = await pool.query(
    `SELECT * FROM sng_registrations WHERE sng_id = $1 ORDER BY registered_at`,
    [sngId],
  )

  const activeCount = regRows.filter((r: any) => r.unregistered_at == null).length

  return {
    ...sng,
    template,
    registrations: regRows.map(rowToRegistration),
    registrant_count: activeCount,
  }
}
