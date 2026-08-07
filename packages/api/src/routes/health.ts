import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { pingRedis } from '@poker/auth'

export const healthRoutes: FastifyPluginAsync = async (fastify) => {
  /** Shallow: no db, no auth. Use for load-balancer checks. */
  fastify.get('/health', async () => ({ ok: true }))

  /** Deep: verifies Postgres + Redis are reachable. Returns 503 if either is down. */
  fastify.get('/health/deep', async (_request, reply) => {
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
    reply.status(allOk ? 200 : 503)
    return { ok: allOk, checks: results }
  })
}
