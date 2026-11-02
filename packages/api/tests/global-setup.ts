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

  console.log('[api-setup] Starting containers…')
  const [pgContainer, redisContainer] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new RedisContainer('redis:7-alpine').start(),
  ])

  const databaseUrl = pgContainer.getConnectionUri()

  console.log('[api-setup] Running migrations…')
  for (const dir of [
    '../../ledger/migrations',
    '../../sng/migrations',
    '../../chain/migrations',
    '../../gateway/migrations',
  ]) {
    await runner({
      databaseUrl,
      dir: path.resolve(__dirname, dir),
      direction: 'up',
      migrationsTable: 'pgmigrations',
      log: () => {},
    })
  }

  provide('databaseUrl', databaseUrl)
  provide('redisUrl', redisContainer.getConnectionUrl())

  return async () => {
    console.log('[api-setup] Stopping containers…')
    await Promise.all([pgContainer.stop(), redisContainer.stop()])
  }
}
