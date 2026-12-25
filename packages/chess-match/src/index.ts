import { randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { assertFunded, refundWallet, settleWallet, getAvailableBalance, getHouseUserId, withSerializable } from '@poker/ledger'
import { createGame } from '@poker/chess'
import type { ChessConfig, ChessResult } from '@poker/chess'

export type { ChessResult }

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TimeControl {
  initialTimeMs: number
  incrementMs:   number
}

export interface ChessMatchRow {
  id:              string
  status:          'open' | 'running' | 'finished' | 'cancelled'
  creator_id:      string
  joiner_id:       string | null
  bot_match:       boolean
  white_user_id:   string | null
  black_user_id:   string | null
  buyin_uatom:     bigint
  fee_uatom:       bigint
  prize_pool_uatom: bigint
  time_control:    TimeControl
  result:          ChessResult | null
  winner_id:       string | null
  result_reason:   string | null
  created_at:      Date
  started_at:      Date | null
  finished_at:     Date | null
  cancelled_at:    Date | null
  wallet_escrow: boolean
  escrow_contract: string | null
  contract_settled: boolean
  escrow_seed:     string | null
}

export interface JoinStarted {
  started:      true
  whiteUserId:  string
  blackUserId:  string
  config:       ChessConfig
}

export interface JoinPending {
  started: false
}

export type JoinResult = JoinStarted | JoinPending

export class ChessMatchError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = 'ChessMatchError'
  }
}

export interface ChessMatchService {
  recordResult(matchId: string, result: ChessResult, winnerId: string | null, reason?: string): Promise<void>
  completeRoom(matchId: string): Promise<void>
  failRoom(matchId: string): Promise<void>
}

// ── Row mapper ────────────────────────────────────────────────────────────────

function rowToMatch(row: any): ChessMatchRow {
  return {
    id:              row.id,
    status:          row.status,
    creator_id:      row.creator_id,
    joiner_id:       row.joiner_id ?? null,
    bot_match:       Boolean(row.bot_match),
    white_user_id:   row.white_user_id ?? null,
    black_user_id:   row.black_user_id ?? null,
    buyin_uatom:     BigInt(row.buyin_uatom),
    fee_uatom:       BigInt(row.fee_uatom ?? 0),
    prize_pool_uatom: BigInt(row.prize_pool_uatom ?? 0),
    time_control:    row.time_control as TimeControl,
    result:          row.result ?? null,
    winner_id:       row.winner_id ?? null,
    result_reason:   row.result_reason ?? null,
    created_at:      row.created_at,
    started_at:      row.started_at ?? null,
    finished_at:     row.finished_at ?? null,
    cancelled_at:    row.cancelled_at ?? null,
    wallet_escrow: Boolean(row.wallet_escrow),
    escrow_contract: row.escrow_contract ?? null,
    contract_settled: Boolean(row.contract_settled),
    escrow_seed:     row.escrow_seed ?? null,
  }
}

// ── Active conflict check ─────────────────────────────────────────────────────

/** Returns an error message if the user has an active chess match, null otherwise. */
export async function activeChessConflict(
  db: Pool | PoolClient,
  userId: string,
  exceptMatchId?: string,
): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM chess_matches
     WHERE (creator_id = $1 OR joiner_id = $1)
       AND id IS DISTINCT FROM $2
       AND status IN ('open', 'running')
     LIMIT 1`,
    [userId, exceptMatchId ?? null],
  )
  return rows.length > 0 ? 'You already have an active chess match' : null
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Create an open match, or immediately seat a bot in a free match. */
export async function createMatch(
  pool: Pool,
  creatorId: string,
  buyinUatom: bigint,
  timeControl: TimeControl,
  addBot = false,
  opts?: { walletEscrow?: boolean },
): Promise<{ id: string }> {
  if (buyinUatom < 0n || buyinUatom > 4_611_686_018_427_387_903n) {
    throw new ChessMatchError('Invalid chess buy-in amount', 'INVALID_BUYIN')
  }
  if (addBot && buyinUatom !== 0n) {
    throw new ChessMatchError('Chess bots are available in free matches', 'BOT_MATCH_MUST_BE_FREE')
  }
  if (!Number.isInteger(timeControl.initialTimeMs) || timeControl.initialTimeMs < 1_000 ||
      timeControl.initialTimeMs > 3_600_000 || !Number.isInteger(timeControl.incrementMs) ||
      timeControl.incrementMs < 0 || timeControl.incrementMs > 60_000) {
    throw new ChessMatchError('Invalid chess time control', 'INVALID_TIME_CONTROL')
  }

  return withSerializable(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [creatorId])
    const conflict = await activeChessConflict(client, creatorId)
    if (conflict) throw new ChessMatchError(conflict, 'ACTIVE_MATCH')
    if (!opts?.walletEscrow && buyinUatom > 0n && await getAvailableBalance(creatorId, client) < buyinUatom) {
      throw new ChessMatchError('Insufficient balance', 'INSUFFICIENT_BALANCE')
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO chess_matches (creator_id, buyin_uatom, time_control, bot_match, wallet_escrow)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [creatorId, String(buyinUatom), JSON.stringify(timeControl), addBot, opts?.walletEscrow ?? false],
    )
    const { id } = rows[0]!
    if (addBot) {
      const botId = await getBotUserId(client)
      await startMatch(client, id, creatorId, botId, timeControl, 0n, botId)
    }
    return { id }
  })
}

/** List all open matches (waiting for a second player). */
export async function listOpenMatches(pool: Pool): Promise<ChessMatchRow[]> {
  const { rows } = await pool.query(
    `SELECT * FROM chess_matches m WHERE status = 'open'
       AND fee_uatom=0 AND escrow_contract IS NULL AND (buyin_uatom=0 OR (wallet_escrow AND EXISTS (
         SELECT 1 FROM wallet_tickets w WHERE w.chess_id=m.id AND w.status='held')))
       ORDER BY created_at DESC LIMIT 100`,
  )
  return rows.map(rowToMatch)
}

export async function listRecentResults(pool: Pool, userId: string): Promise<ChessMatchRow[]> {
  const { rows } = await pool.query(
    `SELECT * FROM chess_matches WHERE status = 'finished' AND $1 IN (creator_id, joiner_id)
     ORDER BY finished_at DESC LIMIT 20`,
    [userId],
  )
  return rows.map(rowToMatch)
}

/** Fetch a single match. Returns null if not found. */
export async function getMatch(pool: Pool, matchId: string): Promise<ChessMatchRow | null> {
  const { rows } = await pool.query(
    `SELECT * FROM chess_matches WHERE id = $1`, [matchId],
  )
  return rows.length > 0 ? rowToMatch(rows[0]) : null
}

/**
 * Join an open match (second player slot).
 * Assigns colors randomly, debits both ledgers, starts the match.
 */
export async function joinMatch(
  pool: Pool,
  matchId: string,
  userId: string,
  opts?: { skipBalanceCheck?: boolean },
): Promise<JoinResult> {
  return withSerializable(pool, client => joinMatchInTx(client, matchId, userId, opts))
}

export async function joinMatchInTx(
  client: PoolClient, matchId: string, userId: string, opts?: { skipBalanceCheck?: boolean },
): Promise<JoinResult> {
  // per-user advisory lock (same as sng pattern)
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [userId])

  const { rows: [row] } = await client.query(
    `SELECT * FROM chess_matches WHERE id = $1 FOR UPDATE`, [matchId],
  )
  if (!row) throw new ChessMatchError('Match not found', 'NOT_FOUND')
  if (row.joiner_id === userId && (row.status === 'running' || row.status === 'finished')) {
    return { started: false }
  }
  if (row.status !== 'open') {
    throw new ChessMatchError('Match is not open', 'NOT_OPEN')
  }
  if (row.creator_id === userId || row.joiner_id === userId) {
    throw new ChessMatchError('Already in this match', 'ALREADY_JOINED')
  }
  if (row.joiner_id !== null) {
    throw new ChessMatchError('Match is already full', 'MATCH_FULL')
  }

  const conflict = await activeChessConflict(client, userId, matchId)
  if (conflict) throw new ChessMatchError(conflict, 'ACTIVE_MATCH')

  const buyin = BigInt(row.buyin_uatom)
  const fee = BigInt(row.fee_uatom ?? 0)
  if (row.escrow_contract) {
    throw new ChessMatchError('Legacy contract requires review', 'LEGACY_ESCROW')
  }
  if (row.wallet_escrow) {
    await assertFunded(client, 'chess', matchId, [row.creator_id, userId], buyin)
    return startMatch(client, matchId, row.creator_id, userId, row.time_control, buyin * 2n)
  }

  if (!opts?.skipBalanceCheck && buyin + fee > 0n) {
    const joinerAvail = await getAvailableBalance(userId, client)
    if (joinerAvail < buyin + fee) {
      throw new ChessMatchError('Insufficient balance', 'INSUFFICIENT_BALANCE')
    }
    const creatorAvail = await getAvailableBalance(row.creator_id, client)
    if (creatorAvail < buyin + fee) {
      throw new ChessMatchError('Creator has insufficient balance', 'INSUFFICIENT_BALANCE')
    }
  }

  // Debit both players atomically
  if (!opts?.skipBalanceCheck && buyin + fee > 0n) {
    const houseId = await getHouseUserId(client)
    for (const uid of [row.creator_id, userId]) {
      await client.query(
        `INSERT INTO ledger_entries
           (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
         VALUES ($1, $2, 'buyin',     'chess_match_id', $3, $4),
                ($5, $6, 'entry_fee', 'chess_match_id', $3, $7)`,
        [
          uid, String(-(buyin + fee)), matchId, `chess_buyin:${matchId}:${uid}`,
          houseId, String(fee), `chess_fee:${matchId}:${uid}`,
        ],
      )
    }
    // Balance guard: verify no player went negative after debits
    const playerIds = [row.creator_id as string, userId]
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
      throw new ChessMatchError(
        `Insufficient balance for players: ${overdrawn.map((r) => r.user_id).join(', ')}`,
        'INSUFFICIENT_BALANCE',
      )
    }
  }

  return startMatch(client, matchId, row.creator_id, userId, row.time_control, buyin * 2n)
}

async function getBotUserId(client: PoolClient): Promise<string> {
  const { rows: [existing] } = await client.query<{ id: string }>(
    `SELECT id FROM users WHERE telegram_id = -3001`,
  )
  if (existing) return existing.id
  const { rows: [bot] } = await client.query<{ id: string }>(
    `INSERT INTO users (telegram_id, first_name, memo_code)
     VALUES (-3001, 'Chess bot', 'CHESSBOT')
     ON CONFLICT (telegram_id) DO UPDATE SET first_name = EXCLUDED.first_name
     RETURNING id`,
  )
  return bot!.id
}

async function startMatch(
  client: PoolClient,
  matchId: string,
  creatorId: string,
  joinerId: string,
  timeControl: TimeControl,
  prizePool: bigint,
  botUserId?: string,
): Promise<JoinStarted> {
  const joinerIsWhite = randomBytes(1)[0]! % 2 === 0
  const whiteUserId = joinerIsWhite ? joinerId : creatorId
  const blackUserId = joinerIsWhite ? creatorId : joinerId
  const config: ChessConfig = {
    matchId, whiteUserId, blackUserId, botUserId,
    timeControlInitialMs: timeControl.initialTimeMs,
    timeControlIncrementMs: timeControl.incrementMs,
  }
  await client.query(
    `UPDATE chess_matches
     SET joiner_id = $2, status = 'running', prize_pool_uatom = $3, started_at = now(),
         white_user_id = $4, black_user_id = $5
     WHERE id = $1`,
    [matchId, joinerId, String(prizePool), whiteUserId, blackUserId],
  )
  await registerRoom(client, matchId, config)
  return { started: true, whiteUserId, blackUserId, config }
}

/** Cancel an open match. Only the creator can cancel before it starts. */
export async function cancelMatch(
  pool: Pool,
  matchId: string,
  userId: string,
): Promise<void> {
  await withSerializable(pool, async (client) => {
    const { rows: [row] } = await client.query(
      `SELECT * FROM chess_matches WHERE id = $1 FOR UPDATE`, [matchId],
    )
    if (!row) throw new ChessMatchError('Match not found', 'NOT_FOUND')
    if (row.creator_id !== userId) throw new ChessMatchError('Only the creator can cancel', 'FORBIDDEN')
    if (row.status === 'cancelled') return
    if (row.status !== 'open') {
      throw new ChessMatchError('Cannot cancel a match that is not open', 'INVALID_STATUS')
    }
    if (row.escrow_contract) throw new ChessMatchError('Legacy contract requires review', 'LEGACY_ESCROW')
    if (row.wallet_escrow) await refundWallet(client, 'chess', matchId)
    await client.query(
      `UPDATE chess_matches SET status = 'cancelled', cancelled_at = now() WHERE id = $1`,
      [matchId],
    )
  })
}

/** Alias: leave before start is the same as cancel for the creator. */
export async function leaveMatch(
  pool: Pool,
  matchId: string,
  userId: string,
): Promise<void> {
  return cancelMatch(pool, matchId, userId)
}

/** Record the game result and pay out the winner (or split on draw). */
export async function recordResult(
  pool: Pool,
  matchId: string,
  result: ChessResult,
  winnerId: string | null,
  reason?: string,
): Promise<void> {
  await withSerializable(pool, async (client) => {
    const { rows: [row] } = await client.query(
      `SELECT * FROM chess_matches WHERE id = $1 FOR UPDATE`, [matchId],
    )
    if (!row) throw new ChessMatchError('Match not found', 'NOT_FOUND')
    if (row.status === 'finished' || row.status === 'cancelled') return  // idempotent
    if (row.status !== 'running') {
      throw new ChessMatchError('Match is not running', 'INVALID_STATUS')
    }

    if (result !== 'white' && result !== 'black' && result !== 'draw') {
      throw new ChessMatchError('Invalid chess result', 'INVALID_RESULT')
    }
    const expectedWinner = result === 'draw' ? null : row[result === 'white' ? 'white_user_id' : 'black_user_id']
    if (winnerId !== expectedWinner || (result !== 'draw' && !winnerId)) {
      throw new ChessMatchError('Winner does not match the recorded colors', 'INVALID_RESULT')
    }

    const prizePool = BigInt(row.prize_pool_uatom)
    if (row.escrow_contract) {
      throw new ChessMatchError('Legacy contract requires review', 'LEGACY_ESCROW')
    }

    if (row.wallet_escrow) {
      const awards = winnerId ? new Map([[winnerId, prizePool]]) : new Map([
        [row.creator_id, BigInt(row.buyin_uatom)], [row.joiner_id, BigInt(row.buyin_uatom)],
      ])
      await settleWallet(client, 'chess', matchId, awards, prizePool)
    } else if (prizePool > 0n) {
      const houseId = await getHouseUserId(client)
      const buyin = BigInt(row.buyin_uatom)

      // Settle house's side of the buyin pool (mirrors sng buyin_pool pattern)
      for (const uid of [row.creator_id as string, row.joiner_id as string]) {
        await client.query(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'buyin', 'chess_match_id', $3, $4)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [houseId, String(buyin), matchId, `chess_buyin_pool:${matchId}:${uid}`],
        )
      }

      // Pay out
      if (winnerId) {
        await client.query(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'payout', 'chess_match_id', $3, $4),
                  ($5, $6, 'payout', 'chess_match_id', $3, $7)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            winnerId, String(prizePool), matchId, `chess_payout:${matchId}:${winnerId}`,
            houseId, String(-prizePool), `chess_payout_house:${matchId}:${winnerId}`,
          ],
        )
      } else {
        // Draw: split evenly; remainder (1 uatom if odd) goes to creator
        const half = prizePool / 2n
        const rem  = prizePool % 2n
        const splits: [string, bigint][] = [
          [row.creator_id as string, half + rem],
          [row.joiner_id  as string, half],
        ]
        for (const [uid, amount] of splits) {
          await client.query(
            `INSERT INTO ledger_entries
               (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'payout', 'chess_match_id', $3, $4),
                    ($5, $6, 'payout', 'chess_match_id', $3, $7)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [uid, String(amount), matchId, `chess_payout:${matchId}:${uid}`,
             houseId, String(-amount), `chess_payout_house:${matchId}:${uid}`],
          )
        }
      }
    }

    await client.query(
      `UPDATE chess_matches
       SET status = 'finished', result = $2, winner_id = $3, result_reason = $4, finished_at = now()
       WHERE id = $1`,
      [matchId, result, winnerId, reason ?? null],
    )
  })
}

/** Record a room as running in room_registry with game_type='chess'. */
async function registerRoom(
  db: PoolClient,
  matchId: string,
  config: ChessConfig,
): Promise<void> {
  await db.query(
    `INSERT INTO room_registry (table_id, sng_id, table_config, game_type, chess_state)
     VALUES ($1, $1, $2, 'chess', $3)`,
    [matchId, JSON.stringify(config), JSON.stringify(createGame(config, Date.now()))],
  )
}

/** Mark the room as finished in room_registry. */
export async function completeRoom(pool: Pool, matchId: string): Promise<void> {
  await pool.query(
    `UPDATE room_registry SET status = 'finished', updated_at = now() WHERE table_id = $1`,
    [matchId],
  )
}

/** Mark the room as needs_review in room_registry. */
export async function failRoom(pool: Pool, matchId: string): Promise<void> {
  await pool.query(
    `UPDATE room_registry SET status = 'needs_review', updated_at = now() WHERE table_id = $1`,
    [matchId],
  )
}

/** Only an operator may retry a paused settlement or refund an unresolved paused match. */
export async function resolvePausedMatch(pool: Pool, matchId: string, action: 'retry' | 'refund'): Promise<void> {
  await withSerializable(pool, async client => {
    const { rows: [match] } = await client.query(
      `SELECT * FROM chess_matches WHERE id = $1 FOR UPDATE`, [matchId],
    )
    const { rows: [room] } = await client.query(
      `SELECT status, chess_state FROM room_registry WHERE table_id = $1 AND game_type = 'chess' FOR UPDATE`,
      [matchId],
    )
    if (!match) throw new ChessMatchError('Match not found', 'NOT_FOUND')
    if (room?.status !== 'needs_review' || match.status !== 'running') {
      throw new ChessMatchError('Match is not paused for review', 'INVALID_STATUS')
    }

    const { rowCount } = await client.query(`SELECT 1 FROM chess_histories WHERE match_id = $1`, [matchId])
    const hasResult = Boolean(rowCount || room.chess_state?.result)
    if (action === 'retry') {
      if (!hasResult) throw new ChessMatchError('No saved result to settle', 'INVALID_STATUS')
      await client.query(`UPDATE room_registry SET updated_at = now() - interval '1 minute' WHERE table_id = $1`, [matchId])
    } else {
      if (hasResult) throw new ChessMatchError('Settle the recorded result', 'INVALID_STATUS')
      const buyin = BigInt(match.buyin_uatom)
      const fee = BigInt(match.fee_uatom)
      if (match.escrow_contract) throw new ChessMatchError('Legacy contract requires review', 'LEGACY_ESCROW')
      if (match.wallet_escrow) await refundWallet(client, 'chess', matchId)
      else if (buyin + fee > 0n) {
        for (const id of [match.creator_id, match.joiner_id]) {
          await client.query(
            `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'adjustment', 'chess_match_id', $3, $4)`,
            [id, String(buyin + fee), matchId, `chess_refund:${matchId}:${id}`],
          )
        }
        if (fee > 0n) {
          await client.query(
            `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
             VALUES ($1, $2, 'adjustment', 'chess_match_id', $3, $4)`,
            [await getHouseUserId(client), String(-2n * fee), matchId, `chess_refund_house:${matchId}`],
          )
        }
      }
      await client.query(`UPDATE chess_matches SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [matchId])
      await client.query(`UPDATE room_registry SET status = 'cancelled', updated_at = now() WHERE table_id = $1`, [matchId])
    }

    await client.query(
      `INSERT INTO admin_actions (operator, command, target_type, target_id)
       VALUES ('admin page', $1, 'chess_match', $2)`,
      [`chess ${action}`, matchId],
    )
  })
}

/** Fetch PGN + result from chess_histories. Returns null if not recorded yet. */
export async function getMoveHistory(
  pool: Pool,
  matchId: string,
): Promise<{ pgn: string; result: ChessResult } | null> {
  const { rows } = await pool.query(
    `SELECT pgn, result FROM chess_histories WHERE match_id = $1`, [matchId],
  )
  if (rows.length === 0) return null
  const row = rows[0]
  // result column is jsonb { winner, reason } or legacy text
  const result = (typeof row.result === 'string' ? row.result : row.result?.winner) as ChessResult
  return { pgn: row.pgn, result }
}

/** True if the user is creator or joiner of this match. */
export async function isParticipant(
  pool: Pool,
  matchId: string,
  userId: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM chess_matches
     WHERE id = $1 AND (creator_id = $2 OR joiner_id = $2)`,
    [matchId, userId],
  )
  return rows.length > 0
}

/** ID of a currently running (or open) chess match for this user, or null. */
export async function getActiveMatchId(
  pool: Pool,
  userId: string,
): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM chess_matches
     WHERE (creator_id = $1 OR joiner_id = $1) AND status IN ('open', 'running')
     LIMIT 1`,
    [userId],
  )
  return rows[0]?.id ?? null
}

/** Factory used by the gateway to inject a ChessMatchService into ChessRoom. */
export function createChessMatchService(pool: Pool): ChessMatchService {
  return {
    recordResult: (matchId, result, winnerId, reason) => recordResult(pool, matchId, result, winnerId, reason),
    completeRoom: (matchId) => completeRoom(pool, matchId),
    failRoom:     (matchId) => failRoom(pool, matchId),
  }
}
