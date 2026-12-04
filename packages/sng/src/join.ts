import crypto from 'node:crypto'
import type { Pool } from 'pg'
import { SngError } from './types.js'

// Same charset as memo codes so the UI is consistent, but join codes are 6
// chars prefixed by "J" in the memo (total 7 chars), which is unambiguous since
// memo codes are exactly 6 chars with no prefix.
const CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

function generateJoinCode(): string {
  let result = ''
  while (result.length < 6) {
    const bytes = crypto.randomBytes(12)
    for (const byte of bytes) {
      if (result.length >= 6) break
      const idx = byte % 32
      if (idx < CHARS.length) result += CHARS[idx]
    }
  }
  return result
}

export interface JoinRequest {
  id: string
  sng_id: string
  user_id: string
  join_code: string
  amount_uatom: bigint
  status: 'pending' | 'confirmed' | 'expired'
  sender_address: string | null
  txhash: string | null
  created_at: Date
  confirmed_at: Date | null
  expires_at: Date
}

function rowToJoinRequest(row: any): JoinRequest {
  return {
    id: row.id,
    sng_id: row.sng_id,
    user_id: row.user_id,
    join_code: row.join_code,
    amount_uatom: BigInt(row.amount_uatom),
    status: row.status,
    sender_address: row.sender_address ?? null,
    txhash: row.txhash ?? null,
    created_at: row.created_at,
    confirmed_at: row.confirmed_at ?? null,
    expires_at: row.expires_at,
  }
}

/** Create (or return existing) a pending join request for a paid table seat.
 * Returns the join code the user must include as memo "J<code>" when depositing. */
export async function createJoinRequest(
  pool: Pool,
  sngId: string,
  userId: string,
): Promise<{ joinCode: string; amountUatom: bigint; expiresAt: Date }> {
  // Validate sng exists, is registering, has space
  const { rows: [sng] } = await pool.query<{
    status: string; buyin_uatom: string; fee_uatom: string; max_players: number; registrant_count: string
  }>(
    `SELECT s.status, t.buyin_uatom, t.fee_uatom, t.max_players,
            COUNT(r.id) FILTER (WHERE r.unregistered_at IS NULL) AS registrant_count
     FROM sngs s
     JOIN sng_templates t ON t.id = s.template_id
     LEFT JOIN sng_registrations r ON r.sng_id = s.id
     WHERE s.id = $1
     GROUP BY s.status, t.buyin_uatom, t.fee_uatom, t.max_players`,
    [sngId],
  )
  if (!sng || sng.status !== 'registering') throw new SngError('Not open for registration', 'NOT_REGISTERING')
  if (Number(sng.registrant_count) >= sng.max_players) throw new SngError('Game is full', 'GAME_FULL')

  const amountUatom = BigInt(sng.buyin_uatom) + BigInt(sng.fee_uatom)
  if (amountUatom === 0n) throw new SngError('Use register directly for free tables', 'FREE_TABLE')

  // Already registered?
  const { rows: existing } = await pool.query(
    `SELECT id FROM sng_registrations WHERE sng_id = $1 AND user_id = $2 AND unregistered_at IS NULL`,
    [sngId, userId],
  )
  if (existing.length > 0) throw new SngError('Already registered', 'ALREADY_REGISTERED')

  // Return existing pending request if still valid
  const { rows: [existingReq] } = await pool.query(
    `SELECT * FROM join_requests WHERE sng_id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > now()`,
    [sngId, userId],
  )
  if (existingReq) {
    const req = rowToJoinRequest(existingReq)
    return { joinCode: req.join_code, amountUatom: req.amount_uatom, expiresAt: req.expires_at }
  }

  // Generate a unique join code (retry on collision)
  for (let i = 0; i < 10; i++) {
    const joinCode = generateJoinCode()
    try {
      const { rows: [row] } = await pool.query(
        `INSERT INTO join_requests (sng_id, user_id, join_code, amount_uatom)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [sngId, userId, joinCode, String(amountUatom)],
      )
      const req = rowToJoinRequest(row)
      return { joinCode: req.join_code, amountUatom: req.amount_uatom, expiresAt: req.expires_at }
    } catch (e: any) {
      if (e.code === '23505') continue // unique collision, retry
      throw e
    }
  }
  throw new Error('Could not generate unique join code after 10 attempts')
}

/** Look up a pending join request by its 6-char code (without the "J" prefix).
 * Called by the chain watcher when a deposit with memo "J<code>" arrives. */
export async function getJoinRequestByCode(
  pool: Pool,
  joinCode: string,
): Promise<JoinRequest | null> {
  const { rows: [row] } = await pool.query(
    `SELECT * FROM join_requests WHERE join_code = $1 AND status = 'pending' AND expires_at > now()`,
    [joinCode],
  )
  return row ? rowToJoinRequest(row) : null
}

/** Mark a join request confirmed when its deposit lands on-chain.
 * Returns the sng_id/user_id for the caller to proceed with register(). */
export async function confirmJoinRequest(
  pool: Pool,
  joinCode: string,
  txhash: string,
  senderAddress: string,
): Promise<{ sngId: string; userId: string } | null> {
  const { rows: [row] } = await pool.query(
    `UPDATE join_requests
     SET status = 'confirmed', sender_address = $2, txhash = $3, confirmed_at = now()
     WHERE join_code = $1 AND status = 'pending' AND expires_at > now()
     RETURNING *`,
    [joinCode, senderAddress, txhash],
  )
  if (!row) return null
  const req = rowToJoinRequest(row)
  return { sngId: req.sng_id, userId: req.user_id }
}

/** Get a user's most recent join request for a given SNG (any status). */
export async function getJoinRequest(
  pool: Pool,
  sngId: string,
  userId: string,
): Promise<JoinRequest | null> {
  const { rows: [row] } = await pool.query(
    `SELECT * FROM join_requests WHERE sng_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [sngId, userId],
  )
  return row ? rowToJoinRequest(row) : null
}

/** Cancel a pending join request (user clicked "cancel" in the deposit modal). */
export async function expireJoinRequest(
  pool: Pool,
  sngId: string,
  userId: string,
): Promise<void> {
  await pool.query(
    `UPDATE join_requests SET status = 'expired'
     WHERE sng_id = $1 AND user_id = $2 AND status = 'pending'`,
    [sngId, userId],
  )
}

/** Returns sender_address for each confirmed join request on this SNG.
 * Used by the auto-payout trigger after the game finishes. */
export async function getPayoutAddresses(
  pool: Pool,
  sngId: string,
): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ user_id: string; sender_address: string }>(
    `SELECT DISTINCT ON (user_id) user_id, sender_address
     FROM join_requests
     WHERE sng_id = $1 AND status = 'confirmed' AND sender_address IS NOT NULL
     ORDER BY user_id, confirmed_at DESC`,
    [sngId],
  )
  return new Map(rows.map(r => [r.user_id, r.sender_address]))
}
