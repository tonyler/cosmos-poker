import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { runner } from 'node-pg-migrate'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { GlobalSetupContext } from 'vitest/node'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

declare module 'vitest' {
  interface ProvidedContext {
    botDbUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start()
  const databaseUrl = container.getConnectionUri()

  const dirs = [
    '../../../packages/ledger/migrations',
    '../../../packages/sng/migrations',
    '../../../packages/chain/migrations',
    '../../../packages/gateway/migrations',
    '../migrations',
  ]

  for (const dir of dirs) {
    await runner({
      databaseUrl,
      dir: path.resolve(__dirname, dir),
      direction: 'up',
      migrationsTable: 'pgmigrations',
      log: () => {},
    })
  }

  provide('botDbUrl', databaseUrl)

  return async () => {
    await container.stop()
  }
}
