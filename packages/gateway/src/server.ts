/**
 * Gateway server entry point.
 *
 * Starts a WebSocket server for clients (GATEWAY_WS_PORT, default 4000)
 * plus a tiny management HTTP API (GATEWAY_MGMT_PORT, default 4001) that
 * accepts room-creation requests from the API service.
 *
 * Required env vars:
 *   DATABASE_URL     – Postgres connection string
 *   REDIS_URL        – Redis connection string
 *
 * Optional env vars:
 *   GATEWAY_WS_PORT    – WebSocket port for clients (default 4000)
 *   GATEWAY_MGMT_PORT  – Internal HTTP port for room management (default 4001)
 *   LOG_LEVEL          – 'silent' | 'info' | 'warn' | 'error' (default 'info')
 */

import http from 'node:http'
import pg from 'pg'
import { Redis } from 'ioredis'
import { Gateway } from './index.js'
import { recoverRooms, syncRooms, syncChessRooms } from './recovery.js'
import { createSngService } from '@poker/sng'
import { createChessMatchService } from '@poker/chess-match'
import { initRedis } from '@poker/auth'
import { init as initLedger } from '@poker/ledger'

const DATABASE_URL = process.env['DATABASE_URL']
const REDIS_URL = process.env['REDIS_URL']

if (!DATABASE_URL || !REDIS_URL) {
  console.error('[gateway] DATABASE_URL and REDIS_URL are required')
  process.exit(1)
}

const WS_PORT = Number(process.env['GATEWAY_WS_PORT'] ?? 4000)
const MGMT_PORT = Number(process.env['GATEWAY_MGMT_PORT'] ?? 4001)
const MGMT_SECRET = process.env['GATEWAY_MGMT_SECRET'] ?? ''

const LOG_LEVEL = process.env['LOG_LEVEL'] ?? 'info'
const MAX_MANAGEMENT_BODY_BYTES = 64 * 1024

const log = {
  info:  (obj: object, msg?: string) => { if (LOG_LEVEL !== 'silent') console.log('[gateway]', msg ?? '', obj) },
  warn:  (obj: object, msg?: string) => { if (LOG_LEVEL !== 'silent') console.warn('[gateway]', msg ?? '', obj) },
  error: (obj: object, msg?: string) => console.error('[gateway]', msg ?? '', obj),
}

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 })
const redis = new Redis(REDIS_URL)
initRedis(REDIS_URL)
initLedger({ connectionString: DATABASE_URL })
const sngService        = createSngService(pool)
const chessMatchService = createChessMatchService(pool)

const gateway = new Gateway({ pool, redis, sngService, chessMatchService, log, port: WS_PORT })
await new Promise<void>(res => gateway.wss.once('listening', res))
log.info({ port: WS_PORT }, 'Gateway WebSocket listening')

// Recover any rooms that were running when the process last crashed
await recoverRooms(pool, redis, sngService, log, gateway)
await syncChessRooms(pool, redis, chessMatchService, log, gateway, true)

// Then keep the rooms here matching their records (see syncRooms).
let checking = false
const syncing = setInterval(() => {
  if (checking) return
  checking = true
  Promise.allSettled([
    syncRooms(pool, redis, sngService, log, gateway),
    syncChessRooms(pool, redis, chessMatchService, log, gateway),
  ])
    .then(results => {
      for (const result of results) {
        if (result.status === 'rejected') log.error({ err: result.reason }, 'Syncing rooms failed')
      }
    })
    .finally(() => { checking = false })
}, 3_000)
syncing.unref()

// ── Management HTTP API ───────────────────────────────────────────────────────
// Only reachable from localhost; NOT exposed to clients.

const mgmt = http.createServer(async (req, res) => {
  // Verify shared secret when configured
  if (MGMT_SECRET) {
    const auth = req.headers['authorization'] ?? ''
    if (auth !== `Bearer ${MGMT_SECRET}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Unauthorized' }))
      return
    }
  }

  if (req.method === 'POST' && req.url === '/rooms') {
    try {
      const body = await readBody(req)
      const { tableId, sngId, config } = JSON.parse(body) as {
        tableId: string
        sngId: string
        config: Parameters<Gateway['createRoom']>[2]
      }
      gateway.createRoom(tableId, sngId, config)
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    } catch (err) {
      log.error({ err }, 'mgmt /rooms error')
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: String(err) }))
    }
    return
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  res.writeHead(404)
  res.end()
})

mgmt.listen(MGMT_PORT, '127.0.0.1', () => {
  log.info({ port: MGMT_PORT }, 'Gateway management HTTP listening')
})

const graceful = async (signal: string) => {
  log.info({ signal }, 'Shutting down gateway…')
  mgmt.close()
  clearInterval(syncing)
  await gateway.close()
  await redis.quit()
  await pool.end()
  process.exit(0)
}

process.on('SIGTERM', graceful)
process.on('SIGINT', graceful)

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_MANAGEMENT_BODY_BYTES) {
        req.destroy(new Error('request body too large'))
        return
      }
      data += chunk.toString()
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}
