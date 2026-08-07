import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { GlobalSetupContext } from 'vitest/node'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string
    redisUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql')
  const { RedisContainer } = await import('@testcontainers/redis')
  const { runner } = await import('node-pg-migrate')

  console.log('[global-setup] Starting Postgres container…')
  const pgContainer = await new PostgreSqlContainer('postgres:16-alpine').start()
  const databaseUrl = pgContainer.getConnectionUri()

  console.log('[global-setup] Starting Redis container…')
  const redisContainer = await new RedisContainer('redis:7-alpine').start()
  const redisUrl = redisContainer.getConnectionUrl()

  const runMigrations = (dir: string) =>
    runner({
      databaseUrl,
      dir,
      direction: 'up',
      migrationsTable: 'pgmigrations',
      log: () => {},
    })

  console.log('[global-setup] Running migrations…')
  await runMigrations(path.resolve(__dirname, '../../ledger/migrations'))
  await runMigrations(path.resolve(__dirname, '../migrations'))

  provide('databaseUrl', databaseUrl)
  provide('redisUrl', redisUrl)

  return async () => {
    console.log('[global-setup] Stopping containers…')
    await pgContainer.stop()
    await redisContainer.stop()
  }
}
