/**
 * Postgres (+ Redis) for a test suite's vitest globalSetup.
 *
 * Default: throwaway Docker containers via testcontainers (what CI does).
 * Without Docker, point it at servers you already run:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5544/postgres   a fresh database is created per run, then dropped
 *   TEST_REDIS_URL=redis://127.0.0.1:6390/15                  used as-is
 * `sandbox/sb test --all` sets both to the sandbox's servers.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Schema order matters: later packages reference earlier tables. */
export const MIGRATIONS = {
  ledger: 'packages/ledger/migrations',
  sng: 'packages/sng/migrations',
  chain: 'packages/chain/migrations',
  gateway: 'packages/gateway/migrations',
  bot: 'apps/bot/migrations',
} as const

export interface TestStack {
  databaseUrl: string
  redisUrl?: string
  stop: () => Promise<void>
}

export async function startTestStack(opts: { migrations: (keyof typeof MIGRATIONS)[]; redis?: boolean }): Promise<TestStack> {
  const stops: (() => Promise<unknown>)[] = []
  const [databaseUrl, redisUrl] = await Promise.all([
    startPostgres(stops),
    opts.redis ? startRedis(stops) : Promise.resolve(undefined),
  ])

  const { runner } = await import('node-pg-migrate')
  for (const key of opts.migrations) {
    await runner({ databaseUrl, dir: path.join(ROOT, MIGRATIONS[key]), direction: 'up', migrationsTable: 'pgmigrations', log: () => {} })
  }

  return { databaseUrl, redisUrl, stop: async () => { for (const stop of stops.reverse()) await stop() } }
}

async function startPostgres(stops: (() => Promise<unknown>)[]): Promise<string> {
  const server = process.env.TEST_PG_URL
  if (!server) {
    const { PostgreSqlContainer } = await import('@testcontainers/postgresql')
    const container = await new PostgreSqlContainer('postgres:16-alpine').start()
    stops.push(() => container.stop())
    return container.getConnectionUri()
  }
  const { default: pg } = await import('pg')
  const name = `test_${randomBytes(4).toString('hex')}`
  const admin = new pg.Client({ connectionString: server })
  await admin.connect()
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()
  stops.push(async () => {
    const c = new pg.Client({ connectionString: server })
    await c.connect()
    await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await c.end()
  })
  const url = new URL(server)
  url.pathname = `/${name}`
  return url.toString()
}

async function startRedis(stops: (() => Promise<unknown>)[]): Promise<string> {
  if (process.env.TEST_REDIS_URL) return process.env.TEST_REDIS_URL
  const { RedisContainer } = await import('@testcontainers/redis')
  const container = await new RedisContainer('redis:7-alpine').start()
  stops.push(() => container.stop())
  return container.getConnectionUrl()
}
