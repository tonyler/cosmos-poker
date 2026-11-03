import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { pingRedis } from '@poker/auth'
import { getWatcherHealth } from '@poker/chain'
import { getLastSolvency } from '../solvency-cron.js'

export const healthRoutes: FastifyPluginAsync<{ pool: import('pg').Pool }> = async (fastify, { pool }) => {
  /** Liveness only: the process is serving requests. */
  fastify.get('/health/live', async () => ({ ok: true }))

  /**
   * Readiness: verifies Postgres + Redis are reachable. Returns 503 if either is down.
   * Also reports the deposit watcher's cursor, lag and last poll time.
   */
  const readiness = async (_request: unknown, reply: { status(code: number): { send(body: unknown): unknown } }) => {
    const checks = await Promise.allSettled([
      ledger.ping().then(() => ({ name: 'postgres', ok: true })),
      pingRedis().then(() => ({ name: 'redis', ok: true })),
    ])

    const results = checks.map((c, i) =>
      c.status === 'fulfilled'
        ? c.value
        : { name: ['postgres', 'redis'][i], ok: false, error: String((c.reason as Error).message) },
    )

    const allOk = results.every((r) => r.ok)
    // Informational: chain services are optional, so the watcher never fails readiness.
    const watcher = allOk ? await getWatcherHealth(pool).catch(() => null) : null
    return reply.status(allOk ? 200 : 503).send({ ok: allOk, checks: results, solvency: getLastSolvency(), watcher })
  }
  fastify.get('/health', readiness)
  fastify.get('/health/deep', readiness)
}
