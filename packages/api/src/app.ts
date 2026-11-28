import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import { ZodError } from 'zod'
import pg from 'pg'
import { Redis } from 'ioredis'
import * as ledger from '@poker/ledger'
import { initRedis, closeRedis } from '@poker/auth'
import { createRpcAdapter } from '@poker/chain'
import { runSolvencyCheck, startSolvencyCron } from './solvency-cron.js'
import { defaultChainAlertLimits, startChainAlerts } from './chain-alerts.js'
import { healthRoutes } from './routes/health.js'
import { sessionRoutes } from './routes/session.js'
import { meRoutes } from './routes/me.js'
import { adminRoutes } from './routes/admin.js'
import { ledgerRoutes } from './routes/ledger.js'
import { sngRoutes } from './routes/sng.js'
import type { OnSngStarted } from './routes/sng.js'
import * as sng from '@poker/sng'

function buildGatewayCallback(mgmtUrl: string, secret?: string): OnSngStarted | undefined {
  if (!mgmtUrl) return undefined
  return async (tableId, sngId, config) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (secret) headers['Authorization'] = `Bearer ${secret}`
    const res = await fetch(`${mgmtUrl}/rooms`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tableId, sngId, config }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Gateway /rooms returned ${res.status}: ${text}`)
    }
  }
}

import { withdrawalRoutes } from './routes/withdrawals.js'
import { chessRoutes } from './routes/chess.js'
import type { Config } from './config.js'

export interface AppExtras {
  /** Called by the gateway integration when an SNG fills and needs a live room. */
  onSngStarted?: OnSngStarted
  /** Turn timeout (ms) forwarded to the table engine. */
  turnTimeoutMs?: number
  streetTransitionMs?: number
  showdownTransitionMs?: number
}

export async function buildApp(config: Config, extras?: AppExtras): Promise<FastifyInstance> {
  const rpc = config.RPC_URL ? await createRpcAdapter(config.RPC_URL) : undefined
  const fastify = Fastify({
    // Production sits behind nginx on the same machine: take the client's
    // address from X-Forwarded-For, but only when the proxy is local.
    trustProxy: 'loopback',
    logger: {
      level: config.LOG_LEVEL,
      redact: {
        // Never log these — they are credentials
        paths: [
          'req.headers.authorization',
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
  const pubRedis = new Redis(config.REDIS_URL)
  const publishEvent = (channel: string, data: object) => {
    pubRedis.publish(channel, JSON.stringify(data)).catch(() => {})
  }

  const sngPool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 })

  // ── Plugins ──────────────────────────────────────────────────────────────
  await fastify.register(cors, { origin: config.NODE_ENV !== 'production' })

  // Limit routes without a custom policy by client IP.
  await fastify.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' })

  // ── Error handler ─────────────────────────────────────────────────────────
  fastify.setErrorHandler(async (error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({ error: 'Validation failed', issues: error.flatten() })
    }
    if (error instanceof sng.SngError) {
      request.log.warn({ code: error.code, message: error.message }, 'Table request rejected')
      return reply.status(400).send({ error: error.message, code: error.code })
    }
    // Fastify wraps validation errors with statusCode
    const status = (error as { statusCode?: number }).statusCode ?? 500
    if (status < 500) return reply.status(status).send({ error: (error as Error).message })

    request.log.error({ err: error }, 'Unhandled error')
    return reply.status(500).send({ error: 'Internal server error' })
  })

  // ── Routes ────────────────────────────────────────────────────────────────
  await fastify.register(healthRoutes, { pool: sngPool })
  await fastify.register(sessionRoutes, { appConfig: config })
  await fastify.register(meRoutes, { appConfig: config, pool: sngPool })
  await fastify.register(ledgerRoutes)
  await fastify.register(adminRoutes, { pool: sngPool, adminToken: config.ADMIN_TOKEN })
  // If no in-process callback supplied (separate-process deploy), call the
  // gateway management HTTP API instead.
  const onSngStarted = extras?.onSngStarted ?? buildGatewayCallback(config.GATEWAY_MGMT_URL, config.GATEWAY_MGMT_SECRET)

  let triggerTournamentTick: (() => void) | undefined
  await fastify.register(sngRoutes, {
    pool: sngPool,
    onSngStarted,
    turnTimeoutMs: extras?.turnTimeoutMs ?? config.TURN_TIMEOUT_MS,
    streetTransitionMs: extras?.streetTransitionMs ?? config.STREET_TRANSITION_MS,
    showdownTransitionMs: extras?.showdownTransitionMs ?? config.SHOWDOWN_TRANSITION_MS,
    publishEvent: config.NODE_ENV !== 'test' ? publishEvent : undefined,
    onRegisterTick: (trigger) => { triggerTournamentTick = trigger },
    freePlay: config.FREE_PLAY,
  })
  // Advance/finalize parent tournaments immediately when a child table finishes
  // instead of waiting up to 5 seconds for the periodic ticker.
  let subRedis: Redis | undefined
  if (config.NODE_ENV !== 'test') {
    subRedis = new Redis(config.REDIS_URL)
    subRedis.subscribe('poker:sng:finished').catch((err) => {
      fastify.log.warn({ err }, 'Failed to subscribe to poker:sng:finished')
    })
    subRedis.on('message', (channel) => {
      if (channel === 'poker:sng:finished') triggerTournamentTick?.()
    })
  }
  await fastify.register(withdrawalRoutes, {
    pool: sngPool,
    bech32Prefix: config.BECH32_PREFIX,
    minWithdrawalUatom: config.MIN_WITHDRAWAL_UATOM,
    withdrawalFeeUatom: config.WITHDRAWAL_FEE_UATOM,
    maxPendingPerUser: config.MAX_PENDING_PER_USER,
    enabled: config.WITHDRAWALS_ENABLED,
    maxSolvencyAgeMs: config.SOLVENCY_INTERVAL_MS * 2,
  })
  await fastify.register(chessRoutes, {
    pool: sngPool,
  })

  // Public lobbies must never accumulate empty 0/N tables. This also covers
  // tables created outside the normal create-and-auto-register API flow.
  const cleanupEmptyTables = () => {
    sng.cancelEmptySngs(sngPool)
      .then(ids => {
        if (ids.length > 0) fastify.log.info({ sngIds: ids }, 'cancelled empty tables')
      })
      .catch(err => fastify.log.error({ err }, 'empty table cleanup failed'))
  }
  cleanupEmptyTables()
  const emptyTableCleanupTimer = setInterval(cleanupEmptyTables, 30_000)

  // ── Solvency cron (only when RPC_URL is configured) ──────────────────────
  let solvencyTimer: NodeJS.Timeout | undefined
  let chainAlertTimer: NodeJS.Timeout | undefined
  if (rpc) {
    // Do not start accepting custody withdrawals until the first independent
    // reconciliation succeeds. The route remains fail-closed if it does not.
    await runSolvencyCheck(
      sngPool, rpc, config.DEPOSIT_ADDRESS,
      BigInt(config.SOLVENCY_DRIFT_THRESHOLD), fastify.log,
    )
    solvencyTimer = startSolvencyCron(
      sngPool,
      rpc,
      config.DEPOSIT_ADDRESS,
      config.SOLVENCY_INTERVAL_MS,
      BigInt(config.SOLVENCY_DRIFT_THRESHOLD),
      fastify.log, false,
    )
    // Alert when the watcher, the withdrawal worker or the solvency check stops.
    chainAlertTimer = startChainAlerts(sngPool, defaultChainAlertLimits(config.SOLVENCY_INTERVAL_MS), 60_000, fastify.log)
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────
  fastify.addHook('onClose', async () => {
    clearInterval(emptyTableCleanupTimer)
    if (solvencyTimer) clearInterval(solvencyTimer)
    if (chainAlertTimer) clearInterval(chainAlertTimer)
    await Promise.all([ledger.close(), closeRedis(), sngPool.end()])
    pubRedis.disconnect()
    subRedis?.disconnect()
  })

  return fastify
}
