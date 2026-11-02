import type { Pool } from 'pg'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fromBech32 } from '@cosmjs/encoding'
import * as ledger from '@poker/ledger'
import { withTransaction } from '@poker/ledger'
import type { WithdrawalRow } from './types.js'

export interface RequestWithdrawalConfig {
  minWithdrawalUatom: number
  withdrawalFeeUatom: number
  maxPendingPerUser: number
  /** Bech32 prefix the destination address must use. Default: 'cosmos'. */
  bech32Prefix?: string
}

export class WithdrawalError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'BELOW_MIN'
      | 'INVALID_ADDRESS'
      | 'WRONG_PREFIX'
      | 'FEE_EXCEEDS_AMOUNT'
      | 'INSUFFICIENT_BALANCE'
      | 'TOO_MANY_PENDING',
  ) {
    super(message)
    this.name = 'WithdrawalError'
  }
}

function fmtAtom(uatom: bigint | number): string {
  const n = BigInt(uatom)
  const whole = n / 1_000_000n
  const frac = (n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : `${whole}`
}

function validateAddress(addr: string, expectedPrefix = 'cosmos'): void {
  let prefix: string
  try {
    ;({ prefix } = fromBech32(addr))
  } catch {
    throw new WithdrawalError(`Invalid bech32 address: ${addr}`, 'INVALID_ADDRESS')
  }
  if (prefix !== expectedPrefix) {
    throw new WithdrawalError(
      `Expected '${expectedPrefix}' prefix, got '${prefix}' — wrong chain?`,
      'WRONG_PREFIX',
    )
  }
}

/**
 * Create a withdrawal request, atomically debiting the ledger.
 *
 * Everything — withdrawal row + two ledger entries — commits in one SERIALIZABLE
 * transaction. If balance is insufficient or pending limit is reached the whole
 * thing rolls back and no row is created.
 */
export async function requestWithdrawal(
  pool: Pool,
  userId: string,
  amountUatom: bigint,
  toAddress: string,
  config: RequestWithdrawalConfig,
  // Public API callers must supply this. The fallback keeps internal tooling
  // and older callers safe by making each independent call unique.
  idempotencyKey: string = randomUUID(),
): Promise<WithdrawalRow> {
  validateAddress(toAddress, config.bech32Prefix ?? 'cosmos')

  if (amountUatom < BigInt(config.minWithdrawalUatom)) {
    throw new WithdrawalError(
      `Minimum withdrawal is ${fmtAtom(config.minWithdrawalUatom)} ATOM (you entered ${fmtAtom(amountUatom)} ATOM)`,
      'BELOW_MIN',
    )
  }

  const feeUatom = BigInt(config.withdrawalFeeUatom)
  // Platform absorbs the chain fee — user receives the full requested amount.
  const netUatom = amountUatom

  const houseId = await ledger.getHouseUserId()
  const maxRetries = 5

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const client = await pool.connect()
    try {
      const row = await withTransaction(client, async () => {
        // Retrying a client request must return the original withdrawal, never
        // create a second debit or on-chain payment.
        const { rows: existing } = await client.query<WithdrawalRow>(
          `SELECT * FROM withdrawals WHERE user_id = $1 AND idempotency_key = $2`,
          [userId, idempotencyKey],
        )
        if (existing[0]) return existing[0]

        // 1. Count in-flight withdrawals for this user
        const { rows: pending } = await client.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM withdrawals
           WHERE user_id = $1 AND status IN ('requested','signing','broadcast')`,
          [userId],
        )
        if (Number(pending[0].cnt) >= config.maxPendingPerUser) {
          throw new WithdrawalError(
            `User already has ${pending[0].cnt} pending withdrawals (max ${config.maxPendingPerUser})`,
            'TOO_MANY_PENDING',
          )
        }

        // 2. Balance check
        const { rows: balRows } = await client.query<{ balance: bigint }>(
          `SELECT
             COALESCE((SELECT SUM(amount_uatom) FROM ledger_entries WHERE user_id = $1), 0)::bigint
             - COALESCE((
               SELECT SUM(t.buyin_uatom + t.fee_uatom)
               FROM sng_registrations r
               JOIN sngs s ON s.id = r.sng_id
               JOIN sng_templates t ON t.id = s.template_id
               WHERE r.user_id = $1 AND r.unregistered_at IS NULL AND s.status = 'registering'
             ), 0)::bigint AS balance`,
          [userId],
        )
        if (balRows[0].balance < amountUatom) {
          throw new WithdrawalError(
            `Insufficient balance: you have ${fmtAtom(balRows[0].balance)} ATOM, tried to withdraw ${fmtAtom(amountUatom)} ATOM`,
            'INSUFFICIENT_BALANCE',
          )
        }

        // 3. Insert withdrawal
        const { rows: wr } = await client.query<WithdrawalRow>(
          `INSERT INTO withdrawals
             (user_id, amount_uatom, fee_uatom, net_uatom, to_address, status, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, 'requested', $6)
           RETURNING *`,
          [userId, String(amountUatom), String(feeUatom), String(netUatom), toAddress, idempotencyKey],
        )
        const withdrawal = wr[0]

        // 4. Ledger debit (user pays gross)
        await client.query(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'withdrawal', 'withdrawal_id', $3, $4)`,
          [userId, String(-amountUatom), withdrawal.id, `withdrawal:${withdrawal.id}`],
        )

        // 5. Ledger fee debit (house pays chain fee on behalf of user)
        await client.query(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'withdrawal_gas', 'withdrawal_id', $3, $4)`,
          [houseId, String(-feeUatom), withdrawal.id, `withdrawal_gas:${withdrawal.id}`],
        )

        return withdrawal
      })

      return row
    } catch (e: any) {
      // Propagate business-logic errors immediately (no retry)
      if (e instanceof WithdrawalError) throw e
      // Retry serialization failures
      if (e.code === '23505') {
        const { rows } = await pool.query<WithdrawalRow>(
          `SELECT * FROM withdrawals WHERE user_id = $1 AND idempotency_key = $2`,
          [userId, idempotencyKey],
        )
        if (rows[0]) return rows[0]
      }
      if (e.code === '40001' && attempt < maxRetries - 1) {
        await sleep(5 + Math.random() * 20 * (attempt + 1))
        continue
      }
      throw e
    } finally {
      client.release()
    }
  }

  throw new Error('requestWithdrawal: max serialization retries exceeded')
}

/**
 * Guarded state-machine transition.
 * Throws if the row is not in the expected status (concurrent update / illegal transition).
 */
export async function transition(
  pool: Pool,
  id: string,
  from: string,
  to: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const sets = ['status = $3', 'updated_at = now()']
  const params: unknown[] = [id, from, to]
  for (const [key, val] of Object.entries(extra)) {
    params.push(val)
    sets.push(`${key} = $${params.length}`)
  }
  const { rowCount } = await pool.query(
    `UPDATE withdrawals SET ${sets.join(', ')} WHERE id = $1 AND status = $2`,
    params,
  )
  if (rowCount !== 1) {
    throw new Error(`Illegal transition ${from} → ${to} for withdrawal ${id} (rowCount=${rowCount})`)
  }
}
