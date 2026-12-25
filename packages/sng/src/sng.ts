import crypto from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { assertFunded, refundWallet, settleWallet, getAvailableBalance, getHouseUserId, withSerializable } from '@poker/ledger'
import type { SngTemplate, Sng, SngRegistration, SngDetail, BlindLevelSpec } from './types.js'
import { payoutSplit } from './payouts.js'
import { SngError } from './types.js'

// ── Row mappers ───────────────────────────────────────────────────────────────

function rowToTemplate(row: any): SngTemplate {
  return {
    id: row.id,
    name: row.name,
    buyin_uatom: BigInt(row.buyin_uatom),
    fee_uatom: BigInt(row.fee_uatom),
    max_players: row.max_players,
    starting_chips: row.starting_chips,
    blind_structure: row.blind_structure as BlindLevelSpec[],
    active: row.active,
    created_at: row.created_at,
  }
}

export function rowToSng(row: any): Sng {
  return {
    id: row.id,
    template_id: row.template_id,
    status: row.status,
    prize_pool_uatom: BigInt(row.prize_pool_uatom),
    allow_bots: Boolean(row.allow_bots),
    starts_at: row.starts_at ?? null,
    parent_id: row.parent_id ?? null,
    round: row.round ?? null,
    created_at: row.created_at,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    cancelled_at: row.cancelled_at ?? null,
    escrow_contract: row.escrow_contract ?? null,
    contract_settled: Boolean(row.contract_settled),
  }
}

function rowToRegistration(row: any): SngRegistration {
  return {
    id: row.id,
    sng_id: row.sng_id,
    user_id: row.user_id,
    seat_index: row.seat_index ?? null,
    registered_at: row.registered_at,
    unregistered_at: row.unregistered_at ?? null,
    finish_place: row.finish_place ?? null,
    payout_uatom: row.payout_uatom != null ? BigInt(row.payout_uatom) : null,
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface CreateTemplateSpec {
  name: string
  buyin_uatom: bigint
  fee_uatom: bigint
  max_players: number
  starting_chips: number
  blind_structure: BlindLevelSpec[]
  /** Player-created templates are kept out of the default-template picker. */
  active?: boolean
}

export async function createTemplate(pool: Pool, spec: CreateTemplateSpec): Promise<SngTemplate> {
  if (!spec.name.trim()) {
    throw new SngError('Template name is required', 'INVALID_TEMPLATE')
  }
  if (spec.buyin_uatom < 0n || spec.fee_uatom < 0n) {
    throw new SngError('Buy-in and fee cannot be negative', 'INVALID_TEMPLATE')
  }
  if (!Number.isSafeInteger(spec.max_players) || spec.max_players < 2 || spec.max_players > 6) {
    throw new SngError('max_players must be an integer between 2 and 6', 'INVALID_TEMPLATE')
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
  const { rows } = await pool.query(
    `INSERT INTO sng_templates
       (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      spec.name,
      String(spec.buyin_uatom),
      String(spec.fee_uatom),
      spec.max_players,
      spec.starting_chips,
      JSON.stringify(spec.blind_structure),
      spec.active ?? true,
    ],
  )
  return rowToTemplate(rows[0])
}

export async function createSng(
  pool: Pool,
  templateId: string,
  opts: { allowBots?: boolean; walletCreator?: string } = {},
): Promise<Sng> {
  const { rows } = await pool.query(
    `INSERT INTO sngs (template_id, status, allow_bots, wallet_creator)
     VALUES ($1, 'registering', $2, $3) RETURNING *`,
    [templateId, opts.allowBots ?? false, opts.walletCreator ?? null],
  )
  return rowToSng(rows[0])
}

/** Record a bust as it happens so the player may join a new table. At a
 * tournament table, anyone but the table's winner is also out of the tournament. */
export async function markEliminated(pool: Pool, sngId: string, userId: string, place: number): Promise<void> {
  const { rows: [table] } = await pool.query<{ parent_id: string | null }>(
    `UPDATE sng_registrations r SET finish_place = $3 FROM sngs s
     WHERE r.sng_id = $1 AND r.user_id = $2 AND r.finish_place IS NULL AND s.id = r.sng_id
     RETURNING s.parent_id`,
    [sngId, userId, place],
  )
  if (!table?.parent_id || place === 1) return
  await withSerializable(pool, async (client) => {
    await client.query(`SELECT 1 FROM sngs WHERE id = $1 FOR UPDATE`, [table.parent_id])
    await placeOut(client, table.parent_id!, [userId])
  })
}

/** Give each player (in the order they went out) the worst place still free. */
export async function placeOut(client: PoolClient, tournamentId: string, userIds: string[]): Promise<void> {
  for (const userId of userIds) {
    await client.query(
      `UPDATE sng_registrations SET finish_place = (
         SELECT COUNT(*) FROM sng_registrations
         WHERE sng_id = $1 AND unregistered_at IS NULL AND finish_place IS NULL)
       WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL AND finish_place IS NULL`,
      [tournamentId, userId],
    )
  }
}

/** Create a table from the current active rules with a creator-selected buy-in.
 * Custom templates are inactive so they never become the next table's default. */
export async function createSngWithBuyIn(
  pool: Pool,
  buyinUatom: bigint,
  opts: { allowBots?: boolean; maxPlayers?: number; walletCreator?: string } = {},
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
       (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure, active)
     SELECT $1, $2, 0, COALESCE($3, max_players), starting_chips, blind_structure, false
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
  if (buyinUatom * BigInt(template.max_players) > 9223372036854775807n) {
    throw new SngError('Prize pool would overflow', 'INVALID_BUYIN')
  }
  return createSng(pool, template.id, opts)
}

export async function register(
  pool: Pool,
  sngId: string,
  userId: string,
  opts: { skipBalanceCheck?: boolean } = {},
): Promise<{ started: boolean }> {
  return withSerializable(pool, client => registerInTx(client, sngId, userId, opts))
}

export async function registerInTx(
  client: PoolClient, sngId: string, userId: string, opts: { skipBalanceCheck?: boolean } = {},
): Promise<{ started: boolean }> {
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

  // One table at a time. This belongs in the transaction so concurrent
  // requests and non-HTTP callers cannot bypass it.
  const conflict = await activeConflict(client, userId, sngId)
  if (conflict) throw new SngError(conflict, 'ACTIVE_TABLE')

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
    throw new SngError('Game is full', 'GAME_FULL')
  }

  // 5. Check available balance within the serializable tx. Existing open
  // registrations reserve their buy-in, but no funds move until game start.
  const buyin = BigInt(template.buyin_uatom)
  const fee = BigInt(template.fee_uatom)
  const total = buyin + fee

  if (sng.wallet_creator) {
    if (fee !== 0n || buyin <= 0n) throw new Error('Invalid wallet table')
    const seats = await client.query('SELECT user_id FROM sng_registrations WHERE sng_id=$1 AND unregistered_at IS NULL', [sngId])
    await assertFunded(client, 'poker', sngId, [...seats.rows.map(r => r.user_id), userId], buyin)
  } else if (!opts.skipBalanceCheck && await getAvailableBalance(userId, client) < total) {
    throw new SngError('Insufficient balance', 'INSUFFICIENT_BALANCE')
  }

  // 6. Insert registration. This is a reservation, not a ledger debit.
  // Someone who left this game before it started joins it again on the same
  // row (one row per player per game; a game that started can't be left).
  await client.query(
    `INSERT INTO sng_registrations (sng_id, user_id) VALUES ($1, $2)
     ON CONFLICT (sng_id, user_id) DO UPDATE SET unregistered_at = NULL, registered_at = now()`,
    [sngId, userId],
  )

  const { rows: [{ count }] } = await client.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
    [sngId],
  )

  // 7. Charge every reserved player atomically when the table fills.
  if (Number(count) === template.max_players) {
    if (sng.wallet_creator) {
      await client.query("UPDATE sngs SET prize_pool_uatom=$2,status='starting',started_at=now() WHERE id=$1",
        [sngId, String(buyin * BigInt(count))])
    } else {
      await chargeEntries(client, sngId, 'starting', !opts.skipBalanceCheck)
    }
    return { started: true }
  }
  return { started: false }
}

/** Why this player can't join another table right now, if they can't. */
export async function activeConflict(
  db: Pool | PoolClient,
  userId: string,
  exceptSngId?: string,
): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT 1
     FROM sng_registrations r
     JOIN sngs s ON s.id = r.sng_id
     WHERE r.user_id = $1 AND r.sng_id IS DISTINCT FROM $2 AND r.unregistered_at IS NULL
       AND (s.status IN ('registering', 'starting') OR (s.status = 'running' AND r.finish_place IS NULL))
     LIMIT 1`,
    [userId, exceptSngId ?? null],
  )
  return rows.length > 0 ? 'You already have an active table' : null
}

/** Leave every game that hasn't started yet (used on self-exclusion). */
export async function unregisterAll(pool: Pool, userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ sng_id: string }>(
    `SELECT r.sng_id FROM sng_registrations r JOIN sngs s ON s.id = r.sng_id
     WHERE r.user_id = $1 AND r.unregistered_at IS NULL AND s.status = 'registering'`,
    [userId],
  )
  for (const { sng_id } of rows) await unregister(pool, sng_id, userId)
  return rows.map(r => r.sng_id)
}

/** Turn every open reservation into a paid entry and move the game to `status`.
 * Without `charge` (free play) no money moves and the prize pool stays 0. */
export async function chargeEntries(
  client: PoolClient,
  sngId: string,
  status: 'starting' | 'running',
  charge: boolean,
): Promise<string[]> {
  const { rows: [t] } = await client.query<{ buyin_uatom: string; fee_uatom: string }>(
    `SELECT t.buyin_uatom, t.fee_uatom FROM sngs s JOIN sng_templates t ON t.id = s.template_id WHERE s.id = $1`,
    [sngId],
  )
  const buyin = BigInt(t!.buyin_uatom)
  const fee = BigInt(t!.fee_uatom)
  const { rows: regs } = await client.query<{ user_id: string }>(
    `SELECT user_id FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL ORDER BY registered_at`,
    [sngId],
  )
  if (charge && buyin + fee > 0n) {
    const houseId = await getHouseUserId(client)
    for (const reg of regs) {
      await client.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
         VALUES ($1, $2, 'buyin', 'sng_id', $3, $4),
                ($5, $6, 'entry_fee', 'sng_id', $3, $7)`,
        [reg.user_id, String(-(buyin + fee)), sngId, `buyin:${sngId}:${reg.user_id}`, houseId, String(fee), `entry_fee:${sngId}:${reg.user_id}`],
      )
    }
    // Balance guard: verify no player went negative after debits
    const playerIds = regs.map((r: { user_id: string }) => r.user_id)
    const { rows: overdrawn } = await client.query<{ user_id: string }>(
      `SELECT user_id FROM (
        SELECT user_id, SUM(amount_uatom) as balance
        FROM ledger_entries
        WHERE user_id = ANY($1)
        GROUP BY user_id
        HAVING SUM(amount_uatom) < 0
      ) neg`,
      [playerIds],
    )
    if (overdrawn.length > 0) {
      throw new SngError(
        `Insufficient balance for players: ${overdrawn.map((r) => r.user_id).join(', ')}`,
        'INSUFFICIENT_BALANCE',
      )
    }
  }
  await client.query(
    `UPDATE sngs SET prize_pool_uatom = $2, status = $3, started_at = now() WHERE id = $1`,
    [sngId, charge ? String(buyin * BigInt(regs.length)) : '0', status],
  )
  return regs.map(r => r.user_id)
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

    if (sng.escrow_contract) throw new SngError('Legacy contract requires review', 'LEGACY_ESCROW')
    if (sng.wallet_creator) await refundWallet(client, 'poker', sngId, userId)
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
      if (sng.wallet_creator) await refundWallet(client, 'poker', sngId)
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
    if (sng.status === 'cancelled' || sng.status === 'finished') return
    if (sng.escrow_contract) throw new SngError('Legacy contract requires review', 'LEGACY_ESCROW')
    if (sng.wallet_creator) {
      if (!force && !['registering','starting'].includes(sng.status)) throw new SngError('Cannot cancel', 'INVALID_STATUS')
      await refundWallet(client, 'poker', sngId)
      await client.query("UPDATE room_registry SET status='cancelled',updated_at=now() WHERE sng_id=$1 AND game_type='poker'", [sngId])
      await client.query('UPDATE sng_registrations SET unregistered_at=now() WHERE sng_id=$1 AND unregistered_at IS NULL', [sngId])
      await client.query("UPDATE sngs SET status='cancelled',cancelled_at=now() WHERE id=$1", [sngId])
      return
    }

    // ponytail: force=true allows disaster-recovery cancellation of running/needs_review SNGs
    if (!force && sng.status !== 'registering' && sng.status !== 'starting') {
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

    const houseId = await getHouseUserId(client)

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

      if (sng.status === 'registering') {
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
    if (alreadyAssigned.length > 0) return alreadyAssigned.map(rowToRegistration)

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

    // Transition to 'running' (a tournament table's clock starts here)
    await client.query(
      `UPDATE sngs SET status = 'running', started_at = COALESCE(started_at, now()) WHERE id = $1`,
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
  await withSerializable(pool, async (client) => {
    // Lock the SNG row and load it inside the transaction
    const { rows: [sng] } = await client.query(
      'SELECT * FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    if (!sng) throw new SngError('SNG not found', 'NOT_FOUND')

    // Idempotent: already finished. A cancelled game was refunded: its result no longer pays.
    if (sng.status === 'finished' || sng.status === 'cancelled') return

    if (sng.status !== 'running') {
      throw new SngError('Cannot record results unless SNG is running', 'INVALID_STATUS')
    }

    // Load template inside the transaction
    const { rows: templateRows } = await client.query(
      'SELECT * FROM sng_templates WHERE id = $1',
      [sng.template_id],
    )
    const template = templateRows[0]
    const buyin = BigInt(template.buyin_uatom)

    // Load active registrations inside the transaction
    const { rows: regRows } = await client.query(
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

    for (const spec of payoutSplit(placements.length)) {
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

    if (sng.escrow_contract) {
      throw new SngError('Legacy contract requires review', 'LEGACY_ESCROW')
    }
    if (sng.wallet_creator) {
      await settleWallet(client, 'poker', sngId, payouts, prizePool)
    } else {
      const houseId = await getHouseUserId(client)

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

// ── Early end (vote-to-end) ──────────────────────────────────────────────────

/** Settle an SNG early: split prize pool proportional to chip stacks.
 *  ponytail: shares the ledger pattern with recordResults but intentionally
 *  duplicated — the payout logic differs (proportional vs placement-based)
 *  and merging would add branches for no reuse. */
export async function recordEarlyEnd(
  pool: Pool,
  sngId: string,
  chipStacks: { userId: string; chips: number }[],
): Promise<void> {
  await withSerializable(pool, async (client) => {
    const { rows: [sng] } = await client.query(
      'SELECT * FROM sngs WHERE id = $1 FOR UPDATE',
      [sngId],
    )
    if (!sng) throw new SngError('SNG not found', 'NOT_FOUND')
    if (sng.status === 'finished' || sng.status === 'cancelled') return
    if (sng.status !== 'running') {
      throw new SngError('Cannot end early unless SNG is running', 'INVALID_STATUS')
    }

    // Only active (non-eliminated) registrants participate in early end.
    // Eliminated players already have finish_place set by markEliminated.
    const { rows: regRows } = await client.query(
      `SELECT * FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL AND finish_place IS NULL`,
      [sngId],
    )
    const registrantUserIds = new Set(regRows.map((r: any) => r.user_id))

    // Validate chip stacks match active registrants
    const stackUserIds = new Set(chipStacks.map((s) => s.userId))
    if (chipStacks.length !== registrantUserIds.size || stackUserIds.size !== chipStacks.length) {
      throw new SngError('Chip stacks must contain each registered user exactly once', 'INVALID_PLACEMENTS')
    }
    for (const uid of registrantUserIds) {
      if (!stackUserIds.has(uid)) throw new SngError(`Missing stack for user ${uid}`, 'INVALID_PLACEMENTS')
    }

    const { rows: templateRows } = await client.query(
      'SELECT * FROM sng_templates WHERE id = $1', [sng.template_id],
    )
    const buyin = BigInt(templateRows[0].buyin_uatom)
    const prizePool = BigInt(sng.prize_pool_uatom)
    const totalChips = chipStacks.reduce((sum, s) => sum + s.chips, 0)

    if (sng.wallet_creator && (!Number.isSafeInteger(totalChips) || totalChips <= 0 ||
        chipStacks.some(s => !Number.isSafeInteger(s.chips) || s.chips < 0))) {
      throw new SngError('Invalid chip stacks', 'INVALID_PLACEMENTS')
    }
    // Compute proportional payouts
    const payouts = new Map<string, bigint>()
    let totalPayout = 0n
    for (const { userId, chips } of chipStacks) {
      const payout = totalChips > 0
        ? (prizePool * BigInt(chips)) / BigInt(totalChips)
        : 0n
      payouts.set(userId, payout)
      totalPayout += payout
    }

    // Remainder to largest stack holder
    const remainder = prizePool - totalPayout
    if (remainder > 0n) {
      const largest = chipStacks.reduce((a, b) => b.chips > a.chips ? b : a)
      payouts.set(largest.userId, (payouts.get(largest.userId) ?? 0n) + remainder)
    }

    // Rank by chips descending for finish_place (ties share place)
    const sorted = [...chipStacks].sort((a, b) => b.chips - a.chips)
    const placeMap = new Map<string, number>()
    let place = 1
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i].chips < sorted[i - 1].chips) place = i + 1
      placeMap.set(sorted[i].userId, place)
    }

    if (sng.escrow_contract) {
      throw new SngError('Legacy contract requires review', 'LEGACY_ESCROW')
    }
    if (sng.wallet_creator) {
      await settleWallet(client, 'poker', sngId, payouts, prizePool)
    } else {
      const houseId = await getHouseUserId(client)

      // Ledger: buyin pool + payouts (same pattern as recordResults)
      if (prizePool > 0n) {
        for (const reg of regRows) {
          await client.query(
            `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'buyin', 'sng_id', $3, $4)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [houseId, String(buyin), sngId, `buyin_pool:${sngId}:${reg.user_id}`],
          )
        }
        for (const [uid, amount] of payouts) {
          const idemKey = `payout:${sngId}:${uid}`
          await client.query(
            `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'payout', 'sng_id', $3, $4)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [uid, String(amount), sngId, idemKey],
          )
          await client.query(
            `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'payout', 'sng_id', $3, $4)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [houseId, String(-amount), sngId, `payout_house:${sngId}:${uid}`],
          )
        }
      }

    }

    // Update registrations
    for (const { userId } of chipStacks) {
      const payout = payouts.get(userId) ?? 0n
      const fp = placeMap.get(userId) ?? chipStacks.length
      await client.query(
        `UPDATE sng_registrations
         SET finish_place = $3, payout_uatom = $4
         WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL`,
        [sngId, userId, fp, String(payout)],
      )
    }

    await client.query(
      `UPDATE sngs SET status = 'finished', finished_at = now() WHERE id = $1`,
      [sngId],
    )
  })
}

// ── Room registry lifecycle ───────────────────────────────────────────────────

/** Record that a game's room should run: the gateway starts every recorded
 * room it isn't running yet. Idempotent: a repeat keeps the first config and
 * returns it, with `created` false. */
export async function registerRoom(
  pool: Pool, tableId: string, sngId: string, config: object,
): Promise<{ created: boolean; config: object }> {
  const { rows: [inserted] } = await pool.query<{ table_config: object }>(
    `INSERT INTO room_registry (table_id, sng_id, table_config)
     VALUES ($1, $2, $3)
     ON CONFLICT (table_id) DO NOTHING
     RETURNING table_config`,
    [tableId, sngId, JSON.stringify(config)],
  )
  if (inserted) return { created: true, config: inserted.table_config }
  const { rows: [existing] } = await pool.query<{ table_config: object }>(
    `SELECT table_config FROM room_registry WHERE table_id = $1`, [tableId],
  )
  return { created: false, config: existing!.table_config }
}

/** Games that should be running but have no room recorded yet: tournament
 * tables just seated, and launches cut short by a crash. Tournaments
 * themselves have no room; their tables do. Only recent games: an old one in
 * this state predates room records and is left for a person to look at. */
export async function tablesToLaunch(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT s.id FROM sngs s
     WHERE COALESCE(s.started_at,s.created_at) > now() - interval '1 hour'
       AND (s.status = 'starting'
         OR (s.status = 'running' AND NOT EXISTS (SELECT 1 FROM room_registry rr WHERE rr.sng_id = s.id::text)))
     ORDER BY s.created_at`,
  )
  return rows.map(r => r.id)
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
            t.starting_chips AS t_starting_chips, t.blind_structure AS t_blind_structure,
            t.active AS t_active,
            t.created_at AS t_created_at,
            COUNT(r.id) FILTER (WHERE r.unregistered_at IS NULL)::int AS registrant_count
     FROM sngs s
     JOIN sng_templates t ON t.id = s.template_id
     LEFT JOIN sng_registrations r ON r.sng_id = s.id
     WHERE s.status = 'registering' AND s.parent_id IS NULL AND s.starts_at IS NULL
       AND t.fee_uatom=0 AND s.escrow_contract IS NULL AND (t.buyin_uatom=0 OR (s.wallet_creator IS NOT NULL AND EXISTS (
         SELECT 1 FROM wallet_tickets w WHERE w.sng_id=s.id AND w.status='held')))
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
      starting_chips: row.t_starting_chips,
      blind_structure: row.t_blind_structure,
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
       AND s.escrow_contract IS NULL AND s.wallet_creator IS NULL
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
            t.starting_chips AS t_starting_chips, t.blind_structure AS t_blind_structure,
            t.active AS t_active,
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
    starting_chips: row.t_starting_chips,
    blind_structure: row.t_blind_structure,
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
