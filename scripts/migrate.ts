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

// All migration directories in dependency order
const migrationDirs = [
  '../packages/ledger/migrations',
  '../packages/sng/migrations',
  '../packages/chain/migrations',
  '../packages/gateway/migrations',
  '../apps/bot/migrations',
]

console.log('[migrate] Running migrations against', databaseUrl.replace(/:\/\/[^@]+@/, '://***@'))

for (const dir of migrationDirs) {
  const resolved = path.resolve(__dirname, dir)
  console.log('[migrate]', dir)
  await runner({
    databaseUrl,
    dir: resolved,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    log: () => {},
  })
}

console.log('[migrate] Done')
