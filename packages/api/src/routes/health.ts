import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { pingRedis } from '@poker/auth'
import { getLastSolvency } from '../solvency-cron.js'

export const healthRoutes: FastifyPluginAsync = async (fastify) => {
  /** Liveness only: the process is serving requests. */
  fastify.get('/health/live', async () => ({ ok: true }))

  /** Readiness: verifies Postgres + Redis are reachable. Returns 503 if either is down. */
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
    return reply.status(allOk ? 200 : 503).send({ ok: allOk, checks: results, solvency: getLastSolvency() })
  }
  fastify.get('/health', readiness)
  fastify.get('/health/deep', readiness)
}
