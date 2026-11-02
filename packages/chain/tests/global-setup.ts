import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { GlobalSetupContext } from 'vitest/node'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql')
  const { runner } = await import('node-pg-migrate')

  console.log('[global-setup] Starting Postgres container…')
  const container = await new PostgreSqlContainer('postgres:16-alpine').start()
  const databaseUrl = container.getConnectionUri()

  const runMigrations = (dir: string) =>
    runner({
      databaseUrl,
      dir,
      direction: 'up',
      migrationsTable: 'pgmigrations',
      log: () => {},
    })

  console.log('[global-setup] Running migrations…')
  // Withdrawal balance checks include funds reserved by open SNG registrations,
  // so this test database needs the ledger and SNG schemas before chain tables.
  await runMigrations(path.resolve(__dirname, '../../ledger/migrations'))
  await runMigrations(path.resolve(__dirname, '../../sng/migrations'))
  await runMigrations(path.resolve(__dirname, '../migrations'))

  provide('databaseUrl', databaseUrl)

  return async () => {
    console.log('[global-setup] Stopping container…')
    await container.stop()
  }
}
