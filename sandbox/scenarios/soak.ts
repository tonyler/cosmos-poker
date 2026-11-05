/**
 * Scenario: many players at once, playing badly on purpose, while things go
 * wrong. Then check that no money was made, lost or stuck.
 *
 *   sandbox/sb run sandbox/scenarios/soak.ts [--players 40] [--minutes 5]
 *
 * For --minutes, every player keeps joining or creating games (free and
 * 1 ATOM Sit & Gos of 2–6, plus two tournaments) and plays random legal
 * actions. Meanwhile players drop their connection for 2–40 s at random, and
 * the gateway and the API are each restarted once. Then nobody joins anything
 * new, every game plays out, and the checks run. Exits non-zero on a failure.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import WebSocket from 'ws'
import pg from 'pg'
import { token, WEB } from '../lib/api.js'

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : def
}
const PLAYERS = Number(arg('players', '40'))
const PLAY_MS = Number(arg('minutes', '5')) * 60_000
const DRAIN_MS = 15 * 60_000
const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4100'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const pick = <T>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)]!
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`)

type Game = { id: string; status: string; buyIn: string; maxPlayers: number; registeredCount: number; myRegistered: boolean; startsAt?: string | null }
type Me = { activeGameId: string | null; availableBalanceUatom?: string; balanceUatom: string }

const base = 900000 + Math.floor(Math.random() * 9000) * 10
const users = Array.from({ length: PLAYERS }, (_, i) => String(base + i))
const tokens = new Map<string, string>()
for (const u of users) tokens.set(u, await token(u))

async function call<T>(user: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(`${WEB}/poker${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens.get(user)}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null)
  if (!res) return { status: 0, data: null as T }
  const text = await res.text()
  try { return { status: res.status, data: JSON.parse(text) as T } } catch { return { status: res.status, data: text as T } }
}

// ── Players at the table: random legal actions, random disconnects ──────────

const stats = { actions: 0, rejected: 0, drops: 0, created: 0, joined: 0 }
let playing = true

function player(user: string) {
  let ws: WebSocket | null = null
  let last = ''
  const connect = () => {
    const socket = new WebSocket(WS_URL)
    ws = socket
    socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', token: tokens.get(user) })))
    socket.on('error', () => {})
    socket.on('close', () => { if (ws === socket && !stopped) setTimeout(connect, 1000) })
    socket.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.type === 'rejected') stats.rejected++
      if (m.type !== 'state' || m.view.actingUserId !== m.view.myUserId) return
      const key = `${m.tableId}:${m.seq}`
      if (key === last) return
      last = key
      const legal = m.view.legalActions as { action: string; minAmount?: number; maxAmount?: number }[]
      if (legal.length === 0) return
      const weights: Record<string, number> = { fold: 1, check: 4, call: 4, bet: 2, raise: 2, allin: 1 }
      const pool = legal.flatMap(a => Array(weights[a.action] ?? 1).fill(a))
      const a = pick(pool)
      const amount = a.minAmount != null && a.maxAmount != null && (a.action === 'bet' || a.action === 'raise')
        ? a.minAmount + Math.floor(Math.random() * (Math.min(a.maxAmount, a.minAmount * 3) - a.minAmount + 1))
        : undefined
      setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) return
        socket.send(JSON.stringify({ type: 'action', tableId: m.tableId, action: a.action, amount, seq: m.seq }))
        stats.actions++
      }, 200 + Math.random() * 1500)
    })
  }
  let stopped = false
  connect()
  return {
    drop(ms: number) {
      const socket = ws
      ws = null
      socket?.close()
      stats.drops++
      setTimeout(() => { if (!stopped) connect() }, ms)
    },
    stop() { stopped = true; ws?.close() },
  }
}

const players = new Map(users.map(u => [u, player(u)]))

// ── In the lobby: keep joining or creating games ─────────────────────────────

async function lobby(user: string) {
  while (playing) {
    await sleep(2000 + Math.random() * 3000)
    if (!playing) break
    const me = (await call<Me>(user, 'GET', '/api/me')).data
    if (!me || me.activeGameId) continue
    const games = (await call<Game[]>(user, 'GET', '/api/sngs')).data
    if (!Array.isArray(games)) continue
    if (games.some(g => g.myRegistered && !g.startsAt && (g.status === 'open' || g.status === 'starting'))) continue
    const available = BigInt(me.availableBalanceUatom ?? me.balanceUatom)
    const open = games.filter(g => !g.startsAt && g.status === 'open' && !g.myRegistered && g.registeredCount < g.maxPlayers && BigInt(g.buyIn) <= available)
    if (open.length > 0 && Math.random() < 0.75) {
      const g = pick(open)
      const r = await call(user, 'POST', `/api/sngs/${g.id}/register`)
      if (r.status === 200) stats.joined++
    } else {
      const buyInAtom = available >= 1_000_000n && Math.random() < 0.5 ? '1' : '0'
      const r = await call(user, 'POST', '/api/sngs', { buyInAtom, maxPlayers: 2 + Math.floor(Math.random() * 5) })
      if (r.status === 201) stats.created++
    }
  }
}

// ── Chaos ─────────────────────────────────────────────────────────────────────

async function chaos() {
  const start = Date.now()
  let gatewayRestarted = false
  let apiRestarted = false
  while (playing) {
    await sleep(5000)
    const user = pick(users)
    players.get(user)!.drop(2000 + Math.random() * 38_000)
    if (!gatewayRestarted && Date.now() - start > PLAY_MS * 0.3) {
      gatewayRestarted = true
      log('restarting the gateway')
      execSync('sandbox/sb restart gateway', { stdio: 'ignore' })
    }
    if (!apiRestarted && Date.now() - start > PLAY_MS * 0.6) {
      apiRestarted = true
      log('restarting the API')
      execSync('sandbox/sb restart api', { stdio: 'ignore' })
    }
  }
}

// ── Run ───────────────────────────────────────────────────────────────────────

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const started = Date.now()

// Half the players also deposit 5 ATOM, so cash and bonus money meet at the tables.
for (const u of users.filter((_, i) => i % 2 === 0)) {
  const { id } = (await call<{ id: string }>(u, 'GET', '/api/me')).data
  await db.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
     SELECT $1::uuid, 5000000, 'deposit', 'soak:' || $1::text UNION ALL
     SELECT id, -5000000, 'deposit', 'soak:' || $1::text || ':house' FROM users WHERE telegram_id = 0`,
    [id],
  )
}

// Two tournaments, a minute in: one paid, one free, a dozen players each.
for (const [i, buyInAtom] of ['1', '0'].entries()) {
  const entrants = users.slice(i * 12, i * 12 + 12)
  const r = await call<{ id: string }>(entrants[0]!, 'POST', '/api/sngs', { buyInAtom, startsAt: new Date(Date.now() + 60_000).toISOString() })
  if (r.status !== 201) { log(`tournament create failed: ${r.status} ${JSON.stringify(r.data)}`); continue }
  for (const u of entrants.slice(1)) await call(u, 'POST', `/api/sngs/${r.data.id}/register`)
  log(`tournament ${r.data.id.slice(0, 8)}: ${buyInAtom} ATOM, ${entrants.length} players`)
}

log(`${PLAYERS} players for ${PLAY_MS / 60_000} min`)
const lobbies = users.map(u => lobby(u))
const chaosDone = chaos()
const progress = setInterval(async () => {
  const { rows } = await db.query<{ status: string; n: number }>(`SELECT status, COUNT(*)::int AS n FROM sngs GROUP BY status ORDER BY status`)
  log(`${rows.map(r => `${r.status} ${r.n}`).join(' · ')} | actions ${stats.actions}, rejected ${stats.rejected}, drops ${stats.drops}`)
}, 30_000)

await sleep(PLAY_MS)
playing = false
await Promise.all([...lobbies, chaosDone])
log('no new games; playing out')

// Leave every game that hasn't started, then wait for the rest to finish.
for (const u of users) {
  const games = (await call<Game[]>(u, 'GET', '/api/sngs')).data
  for (const g of Array.isArray(games) ? games : []) {
    if (g.myRegistered && g.status === 'open') await call(u, 'DELETE', `/api/sngs/${g.id}/register`)
  }
}
const drainUntil = Date.now() + DRAIN_MS
while (Date.now() < drainUntil) {
  const { rows: [{ n }] } = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM sngs WHERE status IN ('registering', 'starting', 'running')`)
  if (n === 0) break
  await sleep(5000)
}
clearInterval(progress)
for (const p of players.values()) p.stop()

// ── Checks ────────────────────────────────────────────────────────────────────

let failures = 0
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`  ${ok ? '✔' : '✘'} ${what}${!ok && detail !== undefined ? ': ' + JSON.stringify(detail) : ''}`)
  if (!ok) failures++
}
const q = async <T>(sql: string) => (await db.query(sql)).rows as T[]

log(`done after ${((Date.now() - started) / 60_000).toFixed(1)} min: ${JSON.stringify(stats)}`)
const counts = await q<{ status: string; n: number }>(`SELECT status, COUNT(*)::int AS n FROM sngs GROUP BY status ORDER BY status`)
console.log('  games:', counts.map(r => `${r.status} ${r.n}`).join(' · '))

const [total] = await q<{ sum: string }>(`SELECT COALESCE(SUM(amount_uatom), 0)::text AS sum FROM ledger_entries`)
check(total!.sum === '0', 'the ledger sums to zero', total)
const pocketTotals = await q<{ pocket: string; sum: string }>(`SELECT pocket, SUM(amount_uatom)::text AS sum FROM ledger_entries GROUP BY pocket`)
check(pocketTotals.every(p => p.sum === '0'), 'cash and bonus each sum to zero (bonus never became cash)', pocketTotals)
const negativePocket = await q(`SELECT user_id, pocket, SUM(amount_uatom)::text AS balance FROM ledger_entries l JOIN users u ON u.id = l.user_id
  WHERE u.telegram_id <> 0 GROUP BY user_id, pocket HAVING SUM(amount_uatom) < 0`)
check(negativePocket.length === 0, 'no player has a negative cash or bonus pocket', negativePocket.slice(0, 5))
const negative = await q(`SELECT user_id, SUM(amount_uatom)::text AS balance FROM ledger_entries l JOIN users u ON u.id = l.user_id WHERE u.telegram_id <> 0 GROUP BY user_id HAVING SUM(amount_uatom) < 0`)
check(negative.length === 0, 'no player has a negative balance', negative)
const unbalanced = await q(`SELECT ref_id, SUM(amount_uatom)::text AS net FROM ledger_entries WHERE ref_type = 'sng_id' GROUP BY ref_id HAVING SUM(amount_uatom) <> 0
  AND ref_id NOT IN (SELECT id::text FROM sngs WHERE status IN ('registering', 'starting', 'running'))`)
check(unbalanced.length === 0, 'every finished game nets to zero', unbalanced.slice(0, 5))
const underpaid = await q(`SELECT s.id, s.prize_pool_uatom::text, COALESCE(SUM(r.payout_uatom), 0)::text AS paid FROM sngs s JOIN sng_registrations r ON r.sng_id = s.id
  WHERE s.status = 'finished' AND s.parent_id IS NULL AND r.unregistered_at IS NULL GROUP BY s.id HAVING COALESCE(SUM(r.payout_uatom), 0) <> s.prize_pool_uatom`)
check(underpaid.length === 0, 'every finished game paid exactly its prize pool', underpaid.slice(0, 5))
const stuck = await q(`SELECT id, status, starts_at IS NOT NULL AS tournament FROM sngs WHERE status IN ('starting', 'running', 'needs_review')`)
check(stuck.length === 0, 'no game is stuck or paused for review', stuck.slice(0, 10))
const rooms = await q(`SELECT table_id, status FROM room_registry WHERE status NOT IN ('finished', 'cancelled')`)
check(rooms.length === 0, 'every room finished or was cancelled', rooms.slice(0, 10))
const unplaced = await q(`SELECT r.sng_id, COUNT(*)::int AS n FROM sng_registrations r JOIN sngs s ON s.id = r.sng_id
  WHERE s.status = 'finished' AND r.unregistered_at IS NULL AND r.finish_place IS NULL GROUP BY r.sng_id`)
check(unplaced.length === 0, 'everyone in a finished game has a place', unplaced.slice(0, 5))
const noHistory = await q(`SELECT s.id FROM sngs s WHERE s.status = 'finished' AND s.starts_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM hand_histories h WHERE h.table_id = s.id::text)`)
check(noHistory.length === 0, 'every finished table has its hand history', noHistory.slice(0, 5))
// Seated somewhere while still in another game: a table started before the
// player went out of the one they were at (bust times from hand histories).
const twoTables = await q<{ kind: string; n: number }>(`
  WITH out AS (
    SELECT h.table_id::uuid AS sng_id, (e->>'userId')::uuid AS user_id, to_timestamp((e->>'at')::bigint / 1000.0) AS out_at
    FROM hand_histories h, jsonb_array_elements(h.event_log) e WHERE e->>'type' = 'player_eliminated')
  SELECT CASE WHEN sa.parent_id IS NULL AND sb.parent_id IS NULL THEN 'two tables'
              WHEN sa.parent_id IS NULL THEN 'table, then dealt into a tournament'
              ELSE 'tournament, then a table' END AS kind, COUNT(*)::int AS n
  FROM sng_registrations a JOIN sng_registrations b ON a.user_id = b.user_id AND a.sng_id <> b.sng_id
  JOIN sngs sa ON sa.id = a.sng_id JOIN sngs sb ON sb.id = b.sng_id
  JOIN out oa ON oa.sng_id = a.sng_id AND oa.user_id = a.user_id
  WHERE sa.starts_at IS NULL AND sb.starts_at IS NULL AND a.unregistered_at IS NULL AND b.unregistered_at IS NULL
    AND NOT (sa.parent_id IS NOT NULL AND sb.parent_id IS NOT NULL)
    AND sb.started_at > sa.started_at AND sb.started_at < oa.out_at - interval '1 second'
  GROUP BY 1`)
const twice = (kind: string) => twoTables.find(r => r.kind === kind)?.n ?? 0
check(twice('two tables') === 0, 'nobody plays two tables at once', twoTables)
check(twice('tournament, then a table') === 0, 'nobody in a tournament is dealt in at a table', twoTables)
console.log(`  · already at a table when their tournament started: ${twice('table, then dealt into a tournament')} (expected; they join it after)`)

const alerts = await q<{ reason: string }>(`SELECT reason FROM alerts WHERE created_at >= to_timestamp(${started} / 1000.0)`)
check(alerts.length === 0, 'no alerts were raised', alerts.slice(0, 5))
for (const svc of ['api', 'gateway']) {
  // Errors logged during this run (logs are shared with earlier runs).
  const errors = fs.readFileSync(`sandbox/.data/logs/${svc}.log`, 'utf8').split('\n').flatMap((line) => {
    try { const e = JSON.parse(line); return e.level >= 50 && e.time >= started ? [`${e.msg} ${e.err?.message ?? ''}`.trim()] : [] } catch { return [] }
  })
  check(errors.length === 0, `no errors in the ${svc} log`, [...new Set(errors)].slice(0, 5))
}

await db.end()
console.log(failures === 0 ? 'all good' : `${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
