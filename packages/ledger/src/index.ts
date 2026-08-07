import crypto from 'node:crypto'
import pg from 'pg'
import type { PoolClient } from 'pg'

// Parse int8/bigint/bigserial as JS BigInt (OID 20)
pg.types.setTypeParser(20, BigInt)

const { Pool } = pg

// ─── Types ───────────────────────────────────────────────────────────────────

export type Reason =
  | 'deposit'
  | 'withdrawal'
  | 'withdrawal_gas'
  | 'buyin'
  | 'payout'
  | 'entry_fee'
  | 'adjustment'

export interface User {
  id: string
  telegram_id: bigint
  memo_code: string
  created_at: Date
}

export interface NewEntry {
  user_id: string
  amount_uatom: bigint
  reason: Reason
  ref_type?: string | null
  ref_id?: string | null
  idempotency_key: string
}

export interface Entry {
  id: bigint
  user_id: string
  amount_uatom: bigint
  reason: Reason
  ref_type: string | null
  ref_id: string | null
  idempotency_key: string
  created_at: Date
}

// ─── Pool ────────────────────────────────────────────────────────────────────

let _pool: pg.Pool | undefined

function pool(): pg.Pool {
  if (!_pool) throw new Error('Ledger not initialized — call init() first')
  return _pool
}

export function init(config: pg.PoolConfig): void {
  _pool = new Pool(config)
}

export async function close(): Promise<void> {
  await _pool?.end()
  _pool = undefined
  _houseUserId = null // reset cache on reconnect
}

// ─── Internal helpers ────────────────────────────────────────────────────────

async function withTransaction<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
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

const MEMO_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no I, L, O, 0, 1

function generateMemoCode(): string {
  return Array.from(crypto.randomBytes(6))
    .map((b) => MEMO_CHARS[b % MEMO_CHARS.length])
    .join('')
}

let _houseUserId: string | null = null

// ─── Public API ──────────────────────────────────────────────────────────────

/** Returns the UUID of the special house account (telegram_id = 0). */
export async function getHouseUserId(): Promise<string> {
  if (_houseUserId) return _houseUserId
  const { rows } = await pool().query<{ id: string }>(
    'SELECT id FROM users WHERE telegram_id = 0',
  )
  if (!rows[0]) throw new Error('House account not found — run migrations')
  _houseUserId = rows[0].id
  return _houseUserId
}

export async function createUser(telegramId: bigint): Promise<User> {
  for (let i = 0; i < 10; i++) {
    const code = generateMemoCode()
    try {
      const { rows } = await pool().query<User>(
        `INSERT INTO users (telegram_id, memo_code) VALUES ($1, $2) RETURNING *`,
        [String(telegramId), code],
      )
      return rows[0]
    } catch (e: any) {
      // Retry only on memo_code collision; propagate telegram_id dupe
      if (e.code === '23505' && String(e.constraint).includes('memo_code')) continue
      throw e
    }
  }
  throw new Error('Failed to generate unique memo_code after 10 attempts')
}

export async function getUserByTelegramId(telegramId: bigint): Promise<User | null> {
  const { rows } = await pool().query<User>(
    'SELECT * FROM users WHERE telegram_id = $1',
    [String(telegramId)],
  )
  return rows[0] ?? null
}

export async function getUserByMemoCode(memoCode: string): Promise<User | null> {
  const { rows } = await pool().query<User>(
    'SELECT * FROM users WHERE memo_code = $1',
    [memoCode],
  )
  return rows[0] ?? null
}

export async function getBalance(userId: string): Promise<bigint> {
  const { rows } = await pool().query<{ balance: bigint }>(
    `SELECT COALESCE(SUM(amount_uatom), 0::bigint)::bigint AS balance
     FROM ledger_entries WHERE user_id = $1`,
    [userId],
  )
  return rows[0].balance
}

/**
 * Post a batch of entries atomically in a single serializable transaction.
 *
 * Idempotency: if ANY key in the batch already exists the whole batch is a
 * no-op; the previously-committed entries for those keys are returned.
 *
 * Balance guard: after insert, any non-house user going negative causes a
 * full rollback.
 *
 * Serialization failures are retried with jitter up to maxRetries.
 */
export async function post(
  entries: NewEntry[],
  opts: { maxRetries?: number } = {},
): Promise<Entry[]> {
  if (entries.length === 0) return []

  const maxRetries = opts.maxRetries ?? 5
  const houseId = await getHouseUserId()
  const keys = entries.map((e) => e.idempotency_key)

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const client = await pool().connect()
    let idempotentNoOp = false

    try {
      const result = await withTransaction(client, async () => {
        // Build parameterized multi-row VALUES
        const params: unknown[] = []
        const valueClauses = entries.map((e, i) => {
          const n = i * 6
          params.push(
            e.user_id,
            String(e.amount_uatom),
            e.reason,
            e.ref_type ?? null,
            e.ref_id ?? null,
            e.idempotency_key,
          )
          return `($${n + 1},$${n + 2},$${n + 3},$${n + 4},$${n + 5},$${n + 6})`
        })

        const { rows: inserted } = await client.query<Entry>(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
           VALUES ${valueClauses.join(',')}
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING *`,
          params,
        )

        if (inserted.length < entries.length) {
          // At least one key already existed → whole batch is a no-op.
          // Signal to read committed data AFTER this transaction rolls back.
          idempotentNoOp = true
          throw new Error('IDEMPOTENT_NO_OP') // triggers ROLLBACK in withTransaction
        }

        // Balance guard: any non-house user must stay >= 0
        const nonHouseIds = [
          ...new Set(entries.map((e) => e.user_id).filter((id) => id !== houseId)),
        ]
        if (nonHouseIds.length > 0) {
          const { rows: overdrawn } = await client.query<{ user_id: string }>(
            `SELECT user_id
             FROM ledger_entries
             WHERE user_id = ANY($1)
             GROUP BY user_id
             HAVING SUM(amount_uatom) < 0`,
            [nonHouseIds],
          )
          if (overdrawn.length > 0) {
            throw new Error(
              `Overdraft: users would go negative: ${overdrawn.map((r) => r.user_id).join(', ')}`,
            )
          }
        }

        return inserted
      })

      return result
    } catch (e: any) {
      if (idempotentNoOp) {
        // Transaction has already been rolled back; re-read committed entries
        const { rows } = await pool().query<Entry>(
          'SELECT * FROM ledger_entries WHERE idempotency_key = ANY($1)',
          [keys],
        )
        return rows
      }
      if (e.code === '40001' && attempt < maxRetries - 1) {
        // Serialization failure — back off and retry
        await new Promise((r) => setTimeout(r, 5 + Math.random() * 20 * (attempt + 1)))
        continue
      }
      throw e
    } finally {
      client.release()
    }
  }

  throw new Error('post(): max serialization retries exceeded')
}

export interface LedgerQueryOpts {
  limit?: number
  /** Keyset cursor: return only entries with id < beforeId (i.e., older). */
  beforeId?: bigint
}

/** Paginated ledger entries for one user, newest first. Limit capped at 100. */
export async function getLedgerEntries(
  userId: string,
  opts: LedgerQueryOpts = {},
): Promise<Entry[]> {
  const limit = Math.min(opts.limit ?? 50, 100)
  const params: unknown[] = [userId]
  let sql = 'SELECT * FROM ledger_entries WHERE user_id = $1'

  if (opts.beforeId !== undefined) {
    params.push(String(opts.beforeId))
    sql += ` AND id < $${params.length}`
  }

  params.push(limit)
  sql += ` ORDER BY id DESC LIMIT $${params.length}`

  const { rows } = await pool().query<Entry>(sql, params)
  return rows
}

/** Connectivity check for health endpoints. */
export async function ping(): Promise<void> {
  await pool().query('SELECT 1')
}

/** Sum of all ledger_entries, grouped by reason. totalLedger should be 0 in a balanced book. */
export async function checkSolvency(): Promise<{
  totalLedger: bigint
  byReason: Record<string, bigint>
}> {
  const { rows } = await pool().query<{ reason: string; total: bigint }>(
    `SELECT reason, SUM(amount_uatom)::bigint AS total
     FROM ledger_entries
     GROUP BY reason`,
  )
  const byReason: Record<string, bigint> = {}
  let totalLedger = 0n
  for (const row of rows) {
    byReason[row.reason] = row.total
    totalLedger += row.total
  }
  return { totalLedger, byReason }
}
