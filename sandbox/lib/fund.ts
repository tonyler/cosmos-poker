/**
 * Give a fake user a balance, as if they had deposited: a deposit entry and
 * the house's opposite entry, so the ledger still sums to zero.
 *
 *   await fund('alice', 10)   // 10 ATOM
 */
import pg from 'pg'
import { token, api } from './api.js'

let db: pg.Pool | null = null

export async function fund(nameOrId: string, atom: number): Promise<void> {
  await token(nameOrId) // first login creates the user
  const { id } = (await api(nameOrId, 'GET', '/api/me')).data as { id: string }
  db ??= new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const uatom = BigInt(Math.round(atom * 1_000_000))
  const key = `sandbox-fund:${id}:${Date.now()}:${Math.random()}`
  await db.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
     SELECT $1::uuid, $2::bigint, 'deposit', $3::text UNION ALL
     SELECT id, -$2::bigint, 'deposit', $3::text || ':house' FROM users WHERE telegram_id = 0`,
    [id, String(uatom), key],
  )
}

export async function closeFund(): Promise<void> {
  await db?.end()
  db = null
}
