import crypto from 'node:crypto'
import { setAlertStore } from './notifier.js'
import { setTimeout as sleep } from 'node:timers/promises'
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

/** A player is a Telegram account (custodial: plays from a stored balance)
 * or a Keplr wallet (signs in with the wallet; deposits from it and withdraws
 * only back to it). */
export interface User {
  id: string
  telegram_id: bigint | null
  wallet_address: string | null
  memo_code: string
  first_name: string | null
  username: string | null
  display_name: string | null
  custom_photo: string | null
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
// Alerts are stored in this process's database, once init() has run.
setAlertStore(() => _pool)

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

export async function withTransaction<T>(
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

/** Connects a client, runs fn in a SERIALIZABLE tx, retries on 40001 with jitter. */
export async function withSerializable<T>(
  pool: pg.Pool,
  fn: (client: PoolClient) => Promise<T>,
  maxRetries = 10,
): Promise<T> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (e: any) {
      await client.query('ROLLBACK').catch(() => {})
      if (e.code === '40001' && attempt < maxRetries - 1) {
        // Jittered and growing, so retries of colliding transactions spread out.
        await sleep(Math.random() * 10 * 2 ** Math.min(attempt, 6))
        continue
      }
      throw e
    } finally {
      client.release()
    }
  }
  throw new Error('withSerializable: max retries exceeded')
}

const MEMO_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no I, L, O, 0, 1

function generateMemoCode(): string {
  return Array.from(crypto.randomBytes(6))
    .map((b) => MEMO_CHARS[b % MEMO_CHARS.length])
    .join('')
}

let _houseUserId: string | null = null

// ─── Public API ──────────────────────────────────────────────────────────────

/** The house account's id (cached; it never changes). Pass a client to read it inside a transaction. */
export async function getHouseUserId(db: { query: PoolClient['query'] } = pool()): Promise<string> {
  if (_houseUserId) return _houseUserId
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM users WHERE telegram_id = 0',
  )
  if (!rows[0]) throw new Error('House account not found — run migrations')
  _houseUserId = rows[0].id
  return _houseUserId
}

export async function createUser(telegramId: bigint): Promise<User> {
  return insertUser('telegram_id', String(telegramId), null)
}

/** A player who signs in with their wallet. Named by their short address. */
export async function createWalletUser(address: string): Promise<User> {
  return insertUser('wallet_address', address, `${address.slice(0, 10)}…${address.slice(-4)}`)
}

async function insertUser(column: 'telegram_id' | 'wallet_address', value: string, firstName: string | null): Promise<User> {
  for (let i = 0; i < 10; i++) {
    const code = generateMemoCode()
    try {
      const { rows } = await pool().query<User>(
        `INSERT INTO users (${column}, memo_code, first_name) VALUES ($1, $2, $3) RETURNING *`,
        [value, code, firstName],
      )
      return rows[0]
    } catch (e: any) {
      // Retry only on memo_code collision; propagate a duplicate account
      if (e.code === '23505' && String(e.constraint).includes('memo_code')) continue
      throw e
    }
  }
  throw new Error('Failed to generate unique memo_code after 10 attempts')
}

export async function getUserById(id: string): Promise<User | null> {
  const { rows } = await pool().query<User>('SELECT * FROM users WHERE id = $1', [id])
  return rows[0] ?? null
}

export async function getUserByWalletAddress(address: string): Promise<User | null> {
  const { rows } = await pool().query<User>('SELECT * FROM users WHERE wallet_address = $1', [address])
  return rows[0] ?? null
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

/** Exact uatom → ATOM text, trailing zeros trimmed: 1_500_000n → "1.5". */
export function formatAtom(uatom: bigint | number | string): string {
  const n = BigInt(uatom)
  const sign = n < 0n ? '-' : ''
  const abs = n < 0n ? -n : n
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${sign}${abs / 1_000_000n}${frac ? `.${frac}` : ''}`
}

/**
 * What a player can spend: their ledger balance minus open table registrations.
 * Table (SNG) entries are reservations charged when the table fills; event
 * entries are charged at registration, so they are already in the ledger sum.
 * The one definition used by registration, withdrawals and /api/me.
 */
export async function getAvailableBalance(
  userId: string,
  db: { query: PoolClient['query'] } = pool(),
): Promise<bigint> {
  const { rows } = await db.query<{ available: bigint }>(
    `SELECT
       COALESCE((SELECT SUM(amount_uatom) FROM ledger_entries WHERE user_id = $1), 0)::bigint
       - COALESCE((
         SELECT SUM(t.buyin_uatom + t.fee_uatom)
         FROM sng_registrations r
         JOIN sngs s ON s.id = r.sng_id
         JOIN sng_templates t ON t.id = s.template_id
         WHERE r.user_id = $1 AND r.unregistered_at IS NULL
           AND s.status = 'registering' AND s.wallet_creator IS NULL AND s.escrow_contract IS NULL
       ), 0)::bigint
       - COALESCE((
         SELECT SUM(buyin_uatom)
         FROM chess_matches
         WHERE (creator_id = $1 OR joiner_id = $1)
           AND status = 'open' AND NOT wallet_escrow AND escrow_contract IS NULL
       ), 0)::bigint AS available`,
    [userId],
  )
  return BigInt(rows[0].available)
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
        // Serialization failure. Jittered and growing, so retries of colliding transactions spread out.
        await sleep(Math.random() * 10 * 2 ** Math.min(attempt, 6))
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

export interface GameHistoryItem {
  sng_id: string
  registered_at: Date
  finished_at: Date | null
  status: string
  buyin_uatom: bigint
  fee_uatom: bigint
  finish_place: number | null
  payout_uatom: bigint | null
}

/** One row per table entered, including free tables which have no ledger entries. */
export async function getGameHistory(userId: string, limit = 50): Promise<GameHistoryItem[]> {
  const { rows } = await pool().query<GameHistoryItem>(
    `SELECT r.sng_id, r.registered_at, s.finished_at, s.status,
            t.buyin_uatom, t.fee_uatom, r.finish_place, r.payout_uatom
       FROM sng_registrations r
       JOIN sngs s ON s.id = r.sng_id
       JOIN sng_templates t ON t.id = s.template_id
      -- A tournament is one game: its tables are rounds, not separate entries.
      -- Exclude tables the player voluntarily left before start.
      WHERE r.user_id = $1 AND s.parent_id IS NULL AND r.unregistered_at IS NULL
      ORDER BY r.registered_at DESC
      LIMIT $2`,
    [userId, Math.min(limit, 100)],
  )
  return rows
}

/** Update a user's self-chosen display name and/or profile photo.
 * Pass undefined to leave a field unchanged, null to clear it. */
export async function updateProfile(
  userId: string,
  opts: { displayName?: string | null; customPhoto?: string | null },
): Promise<void> {
  const fields: string[] = []
  const params: unknown[] = [userId]
  if ('displayName' in opts) { params.push(opts.displayName ?? null); fields.push(`display_name = $${params.length}`) }
  if ('customPhoto' in opts) { params.push(opts.customPhoto ?? null); fields.push(`custom_photo = $${params.length}`) }
  if (fields.length === 0) return
  await pool().query(`UPDATE users SET ${fields.join(', ')} WHERE id = $1`, params)
}

/** Store display name fields sourced from verified Telegram initData. */
export async function setDisplayName(
  userId: string,
  firstName: string | null,
  username: string | null,
  photoUrl?: string | null,
): Promise<void> {
  await pool().query(
    `UPDATE users SET first_name = $2, username = $3, photo_url = COALESCE($4, photo_url) WHERE id = $1`,
    [userId, firstName, username, photoUrl ?? null],
  )
}

/** Connectivity check for health endpoints. */
export async function ping(): Promise<void> {
  await pool().query('SELECT 1')
}

export { notify } from './notifier.js'
export type { NotifyContext } from './notifier.js'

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

export * from './wallet.js'
