import type { Pool, PoolClient } from 'pg'
import { fromBech32 } from '@cosmjs/encoding'
import * as ledger from '@poker/ledger'
import type { WithdrawalRow } from './types.js'

export interface RequestWithdrawalConfig {
  minWithdrawalUatom: number
  withdrawalFeeUatom: number
  maxPendingPerUser: number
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

function validateAddress(addr: string): void {
  let prefix: string
  try {
    ;({ prefix } = fromBech32(addr))
  } catch {
    throw new WithdrawalError(`Invalid bech32 address: ${addr}`, 'INVALID_ADDRESS')
  }
  if (prefix !== 'cosmos') {
    throw new WithdrawalError(
      `Expected cosmos prefix, got '${prefix}' — wrong chain?`,
      'WRONG_PREFIX',
    )
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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
): Promise<WithdrawalRow> {
  validateAddress(toAddress)

  if (amountUatom < BigInt(config.minWithdrawalUatom)) {
    throw new WithdrawalError(
      `Amount ${amountUatom} is below minimum ${config.minWithdrawalUatom} uatom`,
      'BELOW_MIN',
    )
  }

  const feeUatom = BigInt(config.withdrawalFeeUatom)
  const netUatom = amountUatom - feeUatom
  if (netUatom <= 0n) {
    throw new WithdrawalError(
      `Fee (${feeUatom}) equals or exceeds amount (${amountUatom})`,
      'FEE_EXCEEDS_AMOUNT',
    )
  }

  const houseId = await ledger.getHouseUserId()
  const maxRetries = 5

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const client = await pool.connect()
    try {
      const row = await withSerializable(client, async () => {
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
          `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS balance
           FROM ledger_entries WHERE user_id = $1`,
          [userId],
        )
        if (balRows[0].balance < amountUatom) {
          throw new WithdrawalError(
            `Insufficient balance: ${balRows[0].balance} < ${amountUatom}`,
            'INSUFFICIENT_BALANCE',
          )
        }

        // 3. Insert withdrawal
        const { rows: wr } = await client.query<WithdrawalRow>(
          `INSERT INTO withdrawals
             (user_id, amount_uatom, fee_uatom, net_uatom, to_address, status)
           VALUES ($1, $2, $3, $4, $5, 'requested')
           RETURNING *`,
          [userId, String(amountUatom), String(feeUatom), String(netUatom), toAddress],
        )
        const withdrawal = wr[0]

        // 4. Ledger debit (user pays gross)
        await client.query(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'withdrawal', 'withdrawal_id', $3, $4)`,
          [userId, String(-amountUatom), withdrawal.id, `withdrawal:${withdrawal.id}`],
        )

        // 5. Ledger fee credit (house earns fee)
        await client.query(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ($1, $2, 'withdrawal_gas', 'withdrawal_id', $3, $4)`,
          [houseId, String(feeUatom), withdrawal.id, `withdrawal_gas:${withdrawal.id}`],
        )

        return withdrawal
      })

      return row
    } catch (e: any) {
      // Propagate business-logic errors immediately (no retry)
      if (e instanceof WithdrawalError) throw e
      // Retry serialization failures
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

async function withSerializable<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
  try {
    const result = await fn()
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  }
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
