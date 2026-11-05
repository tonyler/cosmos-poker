/**
 * Run all schema migrations against the target database.
 *
 * Usage:
 *   DATABASE_URL=postgres://... node --import tsx scripts/migrate.ts
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runner } from 'node-pg-migrate'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const databaseUrl = process.env['DATABASE_URL']
if (!databaseUrl) {
  console.error('DATABASE_URL is required')
  process.exit(1)
}

console.log('[migrate] Running migrations against', databaseUrl.replace(/:\/\/[^@]+@/, '://***@'))
await runner({
  databaseUrl,
  dir: path.resolve(__dirname, '../migrations'),
  direction: 'up',
  migrationsTable: 'pgmigrations',
  log: () => {},
})

console.log('[migrate] Done')
