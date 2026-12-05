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

import { timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import pg from 'pg'
import { Redis } from 'ioredis'
import { Gateway } from './index.js'
import { recoverRooms, syncRooms, syncChessRooms } from './recovery.js'
import { createSngService, getPayoutAddresses } from '@poker/sng'
import { createChessMatchService } from '@poker/chess-match'
import { initRedis } from '@poker/auth'
import { init as initLedger } from '@poker/ledger'
import { requestWithdrawal, createEscrowClient } from '@poker/chain'
import type { EscrowClient } from '@poker/chain'

const DATABASE_URL = process.env['DATABASE_URL']
const REDIS_URL = process.env['REDIS_URL']

if (!DATABASE_URL || !REDIS_URL) {
  console.error('[gateway] DATABASE_URL and REDIS_URL are required')
  process.exit(1)
}

const WS_PORT = Number(process.env['GATEWAY_WS_PORT'] ?? 4000)
const MGMT_PORT = Number(process.env['GATEWAY_MGMT_PORT'] ?? 4001)
const MGMT_SECRET = process.env['GATEWAY_MGMT_SECRET'] ?? ''
if (!MGMT_SECRET || MGMT_SECRET.trim().length < 16) {
  console.error('[gateway] GATEWAY_MGMT_SECRET must be set (min 16 chars)')
  process.exit(1)
}

const ESCROW_CONTRACT = process.env['ESCROW_CONTRACT'] ?? ''
const RPC_URL = process.env['RPC_URL'] ?? ''
const DENOM = process.env['DENOM'] ?? 'uatom'
const BECH32_PREFIX = process.env['BECH32_PREFIX'] ?? 'cosmos'

const LOG_LEVEL = process.env['LOG_LEVEL'] ?? 'info'
const MAX_MANAGEMENT_BODY_BYTES = 64 * 1024
// ponytail: cap individual auto-payouts at 100 ATOM to limit blast radius
const MAX_AUTO_PAYOUT_UATOM = 100_000_000n

const log = {
  info:  (obj: object, msg?: string) => { if (LOG_LEVEL !== 'silent') console.log('[gateway]', msg ?? '', obj) },
  warn:  (obj: object, msg?: string) => { if (LOG_LEVEL !== 'silent') console.warn('[gateway]', msg ?? '', obj) },
  error: (obj: object, msg?: string) => console.error('[gateway]', msg ?? '', obj),
}

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 })
const redis = new Redis(REDIS_URL)
initRedis(REDIS_URL)
initLedger({ connectionString: DATABASE_URL })

// Optional escrow client for on-chain settlement
let escrow: EscrowClient | undefined
if (ESCROW_CONTRACT && RPC_URL) {
  escrow = await createEscrowClient({
    rpcUrl: RPC_URL,
    contractAddress: ESCROW_CONTRACT,
    denom: DENOM,
    mnemonic: process.env['WITHDRAWAL_MNEMONIC'],
    bech32Prefix: BECH32_PREFIX,
  })
}

const baseSngService = createSngService(pool)
const sngService = {
  ...baseSngService,
  triggerAutoPayouts: async (sngId: string) => {
    // Load payout amounts from settled registrations
    const { rows: placements } = await pool.query<{ user_id: string; payout_uatom: string }>(
      `SELECT user_id, payout_uatom FROM sng_registrations
       WHERE sng_id = $1 AND unregistered_at IS NULL AND payout_uatom > 0`,
      [sngId],
    )
    if (placements.length === 0) return // free game or already processed

    // Check if this is an escrow game
    const { rows: [sngRow] } = await pool.query<{ escrow_contract: string | null; escrow_seed: string | null }>(
      `SELECT escrow_contract, escrow_seed FROM sngs WHERE id = $1`, [sngId],
    )

    if (sngRow?.escrow_contract && escrow) {
      // Escrow game: settle on contract — players claim themselves
      try {
        // Resolve cosmos addresses for winners
        const addresses = await getPayoutAddresses(pool, sngId)
        const escrowPayouts = placements
          .map(p => {
            const addr = addresses.get(p.user_id)
            if (!addr) {
              log.warn({ sngId, userId: p.user_id }, 'No cosmos address for escrow payout')
              return null
            }
            return { address: addr, amount: p.payout_uatom }
          })
          .filter((p): p is { address: string; amount: string } => p !== null)

        await escrow.settleGame(sngId, escrowPayouts, sngRow.escrow_seed ?? '')
        await pool.query(`UPDATE sngs SET contract_settled = true WHERE id = $1`, [sngId])
        log.info({ sngId, payoutCount: escrowPayouts.length }, 'Escrow game settled on contract')
      } catch (err) {
        log.error({ err, sngId }, 'Escrow settlement failed — manual review needed')
      }
      return
    }

    // Legacy: custodial auto-payout via requestWithdrawal
    const addresses = await getPayoutAddresses(pool, sngId)

    for (const { user_id: userId, payout_uatom } of placements) {
      const toAddress = addresses.get(userId)
      if (!toAddress) {
        log.warn({ sngId, userId }, 'No sender_address for auto-payout — winner must claim manually')
        continue
      }
      try {
        const payoutAmount = BigInt(payout_uatom)
        if (payoutAmount > MAX_AUTO_PAYOUT_UATOM) {
          log.warn({ sngId, userId, amountUatom: payout_uatom }, 'Auto-payout exceeds cap — manual review needed')
          continue
        }
        await requestWithdrawal(pool, userId, payoutAmount, toAddress, {
          minWithdrawalUatom: 0,       // bypass minimum for auto-payouts
          withdrawalFeeUatom: 0,       // platform covers chain gas
          maxPendingPerUser: 10,
          bech32Prefix: 'cosmos',
        })
        log.info({ sngId, userId, toAddress, amountUatom: payout_uatom }, 'Auto-payout queued')
      } catch (err) {
        log.error({ err, sngId, userId }, 'Auto-payout request failed — manual review needed')
      }
    }
  },
}
const baseChessMatchService = createChessMatchService(pool)
const chessMatchService = {
  ...baseChessMatchService,
  settleEscrow: async (matchId: string) => {
    const { rows: [row] } = await pool.query<{
      escrow_contract: string | null; escrow_seed: string | null;
      result: string | null; winner_id: string | null;
      creator_id: string; joiner_id: string; buyin_uatom: string;
    }>(
      `SELECT escrow_contract, escrow_seed, result, winner_id, creator_id, joiner_id, buyin_uatom
       FROM chess_matches WHERE id = $1`, [matchId],
    )
    if (!row?.escrow_contract || !escrow) return

    const buyin = BigInt(row.buyin_uatom)
    if (buyin === 0n) return

    // Resolve cosmos addresses for both players
    const { rows: users } = await pool.query<{ id: string; cosmos_address: string | null }>(
      `SELECT id, cosmos_address FROM users WHERE id = ANY($1)`,
      [[row.creator_id, row.joiner_id]],
    )
    const addrMap = new Map(users.map(u => [u.id, u.cosmos_address]))

    const payouts: { address: string; amount: string }[] = []
    if (row.result === 'draw') {
      // Split evenly; odd remainder to creator
      const half = buyin
      for (const uid of [row.creator_id, row.joiner_id]) {
        const addr = addrMap.get(uid)
        if (addr) payouts.push({ address: addr, amount: String(half) })
      }
    } else if (row.winner_id) {
      const addr = addrMap.get(row.winner_id)
      if (addr) payouts.push({ address: addr, amount: String(buyin * 2n) })
    }

    await escrow.settleGame(matchId, payouts, row.escrow_seed ?? '')
    const { markContractSettled } = await import('@poker/chess-match')
    await markContractSettled(pool, matchId)
    log.info({ matchId, payoutCount: payouts.length }, 'Chess escrow game settled on contract')
  },
}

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
  // Verify shared secret (always required — startup check guarantees MGMT_SECRET is set)
  const auth = req.headers['authorization'] ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!token || token.length !== MGMT_SECRET.length || !timingSafeEqual(Buffer.from(token), Buffer.from(MGMT_SECRET))) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Unauthorized' }))
    return
  }

  if (req.method === 'POST' && req.url === '/rooms') {
    try {
      const body = await readBody(req)
      const parsed = JSON.parse(body) as {
        tableId?: unknown
        sngId?: unknown
        config?: unknown
      }
      if (typeof parsed.tableId !== 'string' || typeof parsed.sngId !== 'string' || !parsed.config || typeof parsed.config !== 'object') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Invalid room config' }))
        return
      }
      const { tableId, sngId, config } = parsed as {
        tableId: string; sngId: string; config: Parameters<Gateway['createRoom']>[2]
      }
      gateway.createRoom(tableId, sngId, config)
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    } catch (err) {
      log.error({ err }, 'mgmt /rooms error')
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Internal server error' }))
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
