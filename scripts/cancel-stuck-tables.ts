/**
 * Cancel all stuck open tables, refunding buy-ins properly.
 * Usage: pnpm tsx scripts/cancel-stuck-tables.ts
 */
import pg from 'pg'
import * as sng from '../packages/sng/src/index.js'

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5434/poker',
  max: 3,
})

const { rows } = await pool.query(
  `SELECT id FROM sngs WHERE status IN ('registering', 'starting', 'needs_review')`,
)

if (rows.length === 0) {
  console.log('No stuck tables.')
} else {
  for (const row of rows) {
    await sng.cancelSng(pool, row.id, 'stuck', true)
    console.log(`Cancelled ${row.id}`)
  }
  console.log(`Done — ${rows.length} table(s) cancelled and buy-ins refunded.`)
}

await pool.end()
