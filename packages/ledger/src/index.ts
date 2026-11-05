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
  | 'welcome_bonus'
  | 'adjustment'

export interface User {
  id: string
  telegram_id: bigint
  memo_code: string
  first_name: string | null
  username: string | null
  created_at: Date
}

/** cash: withdrawable. bonus: playable only (see getWithdrawableBalance). */
export type Pocket = 'cash' | 'bonus'

export interface NewEntry {
  user_id: string
  amount_uatom: bigint
  /** Default cash. */
  pocket?: Pocket
  reason: Reason
  ref_type?: string | null
  ref_id?: string | null
  idempotency_key: string
}

export interface Entry {
  id: bigint
  user_id: string
  amount_uatom: bigint
  pocket: Pocket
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

/** Returns the UUID of the special house account (telegram_id = 0). */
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

/** Exact uatom → ATOM text, trailing zeros trimmed: 1_500_000n → "1.5". */
export function formatAtom(uatom: bigint | number | string): string {
  const n = BigInt(uatom)
  const sign = n < 0n ? '-' : ''
  const abs = n < 0n ? -n : n
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${sign}${abs / 1_000_000n}${frac ? `.${frac}` : ''}`
}

/** A player's balance in each pocket. */
export async function getPockets(
  userId: string,
  db: { query: PoolClient['query'] } = pool(),
): Promise<{ cash: bigint; bonus: bigint }> {
  const { rows: [row] } = await db.query<{ cash: string; bonus: string }>(
    `SELECT COALESCE(SUM(amount_uatom) FILTER (WHERE pocket = 'cash'), 0)::text AS cash,
            COALESCE(SUM(amount_uatom) FILTER (WHERE pocket = 'bonus'), 0)::text AS bonus
     FROM ledger_entries WHERE user_id = $1`,
    [userId],
  )
  return { cash: BigInt(row!.cash), bonus: BigInt(row!.bonus) }
}

/**
 * What a player can withdraw: their cash, less any cash their open
 * registrations will take (buy-ins are paid from bonus first). Bonus money is
 * never withdrawable, and neither are winnings paid from it.
 */
export async function getWithdrawableBalance(
  userId: string,
  db: { query: PoolClient['query'] } = pool(),
): Promise<bigint> {
  const [{ cash }, available] = await Promise.all([getPockets(userId, db), getAvailableBalance(userId, db)])
  const withdrawable = cash < available ? cash : available
  return withdrawable > 0n ? withdrawable : 0n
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
           AND s.status = 'registering'
       ), 0)::bigint AS available`,
    [userId],
  )
  return BigInt(rows[0].available)
}

/**
 * Give a player their one-time 10 ATOM welcome balance, in their bonus
 * pocket: playable, never withdrawable.
 *
 * The stable idempotency keys make this safe to call on every login, including
 * concurrent first-login requests.  The matching house debit keeps the ledger
 * balanced while clearly separating promotional funds from deposits.
 */
export async function grantWelcomeBonus(userId: string): Promise<Entry[]> {
  const amount = 10_000_000n // 10 ATOM in uatom
  const houseId = await getHouseUserId()
  const key = `welcome_bonus:${userId}`

  return post([
    {
      user_id: userId,
      amount_uatom: amount,
      pocket: 'bonus',
      reason: 'welcome_bonus',
      ref_type: 'welcome_bonus',
      ref_id: userId,
      idempotency_key: key,
    },
    {
      // The house side is bonus too: each pocket sums to zero across everyone.
      user_id: houseId,
      amount_uatom: -amount,
      pocket: 'bonus',
      reason: 'welcome_bonus',
      ref_type: 'welcome_bonus',
      ref_id: userId,
      idempotency_key: `${key}:house`,
    },
  ])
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
          const n = i * 7
          params.push(
            e.user_id,
            String(e.amount_uatom),
            e.pocket ?? 'cash',
            e.reason,
            e.ref_type ?? null,
            e.ref_id ?? null,
            e.idempotency_key,
          )
          return `($${n + 1},$${n + 2},$${n + 3},$${n + 4},$${n + 5},$${n + 6},$${n + 7})`
        })

        const { rows: inserted } = await client.query<Entry>(
          `INSERT INTO ledger_entries
             (user_id, amount_uatom, pocket, reason, ref_type, ref_id, idempotency_key)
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
      WHERE r.user_id = $1 AND s.parent_id IS NULL
      ORDER BY r.registered_at DESC
      LIMIT $2`,
    [userId, Math.min(limit, 100)],
  )
  return rows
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
