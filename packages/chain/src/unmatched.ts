import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { depositIdempotencyKey } from './decoder.js'
import type { Deposit } from './types.js'

export interface UnmatchedRow {
  id: number
  txhash: string
  msg_index: number
  sub_index: number
  from_address: string
  amount_uatom: bigint
  memo: string | null
  height: number
  status: 'pending' | 'resolved' | 'refunded'
  resolved_user_id: string | null
  created_at: Date
  resolved_at: Date | null
}

/**
 * Insert an unmatched deposit. ON CONFLICT DO NOTHING makes this idempotent on
 * replay. Returns true only the first time, so its caller alerts once.
 */
export async function insertUnmatched(
  pool: Pool,
  deposit: Deposit,
  height: number,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO unmatched_deposits
       (txhash, msg_index, sub_index, from_address, amount_uatom, memo, height)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (txhash, msg_index, sub_index) DO NOTHING`,
    [
      deposit.txhash,
      deposit.msgIndex,
      deposit.subIndex,
      deposit.fromAddress,
      String(deposit.amount),
      deposit.memo || null,
      height,
    ],
  )
  return rowCount === 1
}

/**
 * Manually match an unmatched deposit to a user.
 *
 * Order: post ledger entry first (idempotent), then mark resolved.
 * If called twice, the second call is a no-op — the WHERE status='pending'
 * guard prevents double-marking; the ledger idempotency prevents double-credit.
 */
export async function resolveUnmatched(
  pool: Pool,
  unmatchedId: number,
  userId: string,
): Promise<void> {
  const { rows } = await pool.query<UnmatchedRow>(
    'SELECT * FROM unmatched_deposits WHERE id = $1',
    [unmatchedId],
  )
  const row = rows[0]
  if (!row) throw new Error(`Unmatched deposit ${unmatchedId} not found`)
  if (row.status === 'resolved') return // idempotent

  const houseId = await ledger.getHouseUserId()
  const ikey = depositIdempotencyKey(row.txhash, row.msg_index, row.sub_index)
  const amount = BigInt(row.amount_uatom)

  // 1. Post ledger entry (idempotent via idempotency_key)
  await ledger.post([
    {
      user_id: userId,
      amount_uatom: amount,
      reason: 'deposit',
      ref_type: 'txhash',
      ref_id: row.txhash,
      idempotency_key: ikey,
    },
    {
      user_id: houseId,
      amount_uatom: -amount,
      reason: 'deposit',
      ref_type: 'txhash',
      ref_id: row.txhash,
      idempotency_key: `${ikey}:house`,
    },
  ])

  // 2. Mark resolved (only if still pending — safe for double calls)
  await pool.query(
    `UPDATE unmatched_deposits
     SET status = 'resolved', resolved_user_id = $2, resolved_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [unmatchedId, userId],
  )
}
