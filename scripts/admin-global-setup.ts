import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { GlobalSetupContext } from 'vitest/node'
import pg from 'pg'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

declare module 'vitest' {
  interface ProvidedContext {
    adminDatabaseUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql')
  const { runner } = await import('node-pg-migrate')

  console.log('[admin-setup] Starting Postgres container…')
  const container = await new PostgreSqlContainer('postgres:16-alpine').start()
  const databaseUrl = container.getConnectionUri()

  console.log('[admin-setup] Running migrations…')
  for (const dir of [
    '../packages/ledger/migrations',
    '../packages/sng/migrations',
    '../packages/chain/migrations',
    '../packages/gateway/migrations',
  ]) {
    await runner({
      databaseUrl,
      dir: path.resolve(__dirname, dir),
      direction: 'up',
      migrationsTable: 'pgmigrations',
      log: () => {},
    })
  }

  // Parse bigints from pg
  pg.types.setTypeParser(20, BigInt)

  provide('adminDatabaseUrl', databaseUrl)

  return async () => {
    console.log('[admin-setup] Stopping container…')
    await container.stop()
  }
}
