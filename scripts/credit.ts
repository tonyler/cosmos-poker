/**
 * Credit a user's balance for local development.
 *
 * Usage:
 *   set -a; source .env; set +a
 *   pnpm tsx scripts/credit.ts <telegram_id> <amount_uatom>
 *
 * Example — credit 10 ATOM to Telegram user 1883118460:
 *   pnpm tsx scripts/credit.ts 1883118460 10000000
 *
 * The user must have logged into the miniapp at least once so their row exists.
 */

import pg from 'pg'
import { randomUUID } from 'crypto'

if (process.env['NODE_ENV'] === 'production') {
  console.error('credit.ts is disabled in production. Use the admin API instead.')
  process.exit(1)
}

const [, , telegramIdArg, amountArg] = process.argv

if (!telegramIdArg || !amountArg) {
  console.error('Usage: pnpm tsx scripts/credit.ts <telegram_id> <amount_uatom>')
  process.exit(1)
}

const telegramId = BigInt(telegramIdArg)
const amountUatom = BigInt(amountArg)

if (amountUatom <= 0n) {
  console.error('amount_uatom must be positive')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 })

try {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE telegram_id = $1',
    [String(telegramId)],
  )

  if (rows.length === 0) {
    console.error(`User telegram_id=${telegramId} not found. They must log in to the miniapp first.`)
    process.exit(1)
  }

  const userId = rows[0].id
  const key = `admin-credit-${randomUUID()}`
  // Operator credits are real financial events. Keep the ledger balanced by
  // debiting the house in the same database transaction.
  await pool.query('BEGIN')
  try {
    const { rows: houseRows } = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE telegram_id = 0 FOR UPDATE',
    )
    if (!houseRows[0]) throw new Error('House account is missing')
    await pool.query(
      `INSERT INTO ledger_entries (user_id, amount_uatom, reason, ref_type, ref_id, idempotency_key)
       VALUES ($1, $2, 'adjustment', 'admin_credit', $3, $4),
              ($5, $6, 'adjustment', 'admin_credit', $3, $7)`,
      [
        userId, String(amountUatom), key, key,
        houseRows[0].id, String(-amountUatom), `${key}:house`,
      ],
    )
    await pool.query('COMMIT')
  } catch (err) {
    await pool.query('ROLLBACK').catch(() => {})
    throw err
  }

  const { rows: bal } = await pool.query<{ balance: string }>(
    'SELECT COALESCE(SUM(amount_uatom), 0)::text AS balance FROM ledger_entries WHERE user_id = $1',
    [userId],
  )

  console.log(`Credited ${amountUatom} uatom to telegram_id=${telegramId}`)
  console.log(`New balance: ${bal[0].balance} uatom (${Number(bal[0].balance) / 1_000_000} ATOM)`)
} finally {
  await pool.end()
}
