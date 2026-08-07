import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import { ZodError } from 'zod'
import * as ledger from '@poker/ledger'
import { initRedis, closeRedis } from '@poker/auth'
import { healthRoutes } from './routes/health.js'
import { sessionRoutes } from './routes/session.js'
import { meRoutes } from './routes/me.js'
import { ledgerRoutes } from './routes/ledger.js'
import type { Config } from './config.js'

export async function buildApp(config: Config): Promise<FastifyInstance> {
  const fastify = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: {
        // Never log these — they are credentials
        paths: [
          'req.headers.authorization',
          'body.initData',
          'body.token',
          '*.botToken',
        ],
        censor: '[REDACTED]',
      },
    },
  })

  // Boot connections
  ledger.init({ connectionString: config.DATABASE_URL, max: 10 })
  initRedis(config.REDIS_URL)

  // ── Plugins ──────────────────────────────────────────────────────────────
  await fastify.register(cors, { origin: config.NODE_ENV !== 'production' })

  // rate-limit is opt-in per route (global: false)
  await fastify.register(rateLimit, { global: false })

  // ── Error handler ─────────────────────────────────────────────────────────
  fastify.setErrorHandler(async (error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({ error: 'Validation failed', issues: error.flatten() })
    }
    // Fastify wraps validation errors with statusCode
    const status = (error as { statusCode?: number }).statusCode ?? 500
    if (status < 500) return reply.status(status).send({ error: (error as Error).message })

    request.log.error({ err: error }, 'Unhandled error')
    return reply.status(500).send({ error: 'Internal server error' })
  })

  // ── Routes ────────────────────────────────────────────────────────────────
  await fastify.register(healthRoutes)
  await fastify.register(sessionRoutes, { appConfig: config })
  await fastify.register(meRoutes, { appConfig: config })
  await fastify.register(ledgerRoutes)

  // ── Cleanup ───────────────────────────────────────────────────────────────
  fastify.addHook('onClose', async () => {
    await Promise.all([ledger.close(), closeRedis()])
  })

  return fastify
}
