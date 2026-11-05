/**
 * Scenario: break a live game for real, then fix it from the admin page.
 *
 *   sandbox/sb run sandbox/scenarios/admin.ts
 *
 * 1. A 1 ATOM Sit & Go is playing. The gateway stops and its saved state is
 *    corrupted, so on restart it can't bring the table back: the table is
 *    paused and an alert is raised. On the admin page: "Restart table". The
 *    table is dealt again and plays to the end.
 * 2. A 1 ATOM tournament is playing. The same happens to one of its tables,
 *    which pauses the tournament. On the admin page: "Refund everyone". Every
 *    entrant gets their buy-in back and the other table closes.
 * Screenshots of the admin page land in sandbox/.data/shots/.
 */
import { execSync } from 'node:child_process'
import WebSocket from 'ws'
import pg from 'pg'
import type { Page } from 'playwright-core'
import { api, token, WEB } from '../lib/api.js'
import { fund, closeFund } from '../lib/fund.js'
import { launch, shot, screenText } from '../lib/browser.js'

const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4100'
const REDIS_PORT = process.env.SANDBOX_REDIS_PORT ?? '6390'
const ADMIN_TOKEN = process.env.ADMIN_TOKEN
if (!ADMIN_TOKEN) throw new Error('ADMIN_TOKEN missing from sandbox/env.sandbox')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const q = async <T>(sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as T[]

let failures = 0
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`  ${ok ? '✔' : '✘'} ${what}${!ok && detail !== undefined ? ': ' + JSON.stringify(detail) : ''}`)
  if (!ok) failures++
}
const until = async (what: string, ok: () => Promise<boolean>, timeoutMs = 60_000) => {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await ok()) return true
    await sleep(1000)
  }
  check(false, `${what} (timed out)`)
  return false
}

/** Bots that check or call at any table they're seated at, reconnecting like the app. */
function bots(users: string[]) {
  let stopped = false
  for (const user of users) {
    void token(user).then((t) => {
      const connect = () => {
        const ws = new WebSocket(WS_URL)
        let last = ''
        ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: t })))
        ws.on('error', () => {})
        ws.on('close', () => { if (!stopped) setTimeout(connect, 1000) })
        ws.on('message', (raw) => {
          const m = JSON.parse(raw.toString())
          if (m.type !== 'state' || m.view.actingUserId !== m.view.myUserId) return
          const key = `${m.tableId}:${m.seq}`
          if (key === last) return
          last = key
          const legal = m.view.legalActions as { action: string }[]
          const pick = legal.find(a => a.action === 'allin') ?? legal.find(a => a.action === 'call') ?? legal.find(a => a.action === 'check')
          if (pick) setTimeout(() => ws.send(JSON.stringify({ type: 'action', tableId: m.tableId, action: pick.action, seq: m.seq })), 300)
        })
        sockets.push(ws)
      }
      connect()
    })
  }
  const sockets: WebSocket[] = []
  return () => { stopped = true; for (const ws of sockets) ws.close() }
}

/** Stop the gateway, corrupt one table's saved state, start it again. */
function breakTable(tableId: string) {
  const pid = execSync(`sandbox/sb status | awk '/gateway/{print $NF}'`, { encoding: 'utf8' }).trim()
  execSync(`kill ${pid}`)
  execSync('sleep 2')
  execSync(`redis-cli -p ${REDIS_PORT} SET room:snapshot:${tableId} '{corrupt'`)
  execSync('sandbox/sb up', { stdio: 'ignore' })
}

async function adminPage(page: Page, label: string) {
  await page.goto(`${WEB}/poker/api/admin`)
  if (await page.locator('#token').isVisible().catch(() => false)) {
    await page.fill('#token', ADMIN_TOKEN!)
    await page.click('#login button')
  }
  await page.waitForSelector('#dash:not([hidden])', { timeout: 10_000 })
  await page.waitForTimeout(500)
  console.log(`  admin page: ${await shot(page, `admin-${label}`, { fullPage: true })}`)
  return screenText(page)
}

async function balances(users: string[]) {
  return Promise.all(users.map(async u => BigInt(((await api(u, 'GET', '/api/me')).data as { balanceUatom: string }).balanceUatom)))
}

const base = 970000 + Math.floor(Math.random() * 9000) * 3
const browser = await launch()
const page = await (await browser.newContext({ viewport: { width: 900, height: 900 } })).newPage()
page.on('dialog', d => void d.accept())

// ── 1. A paused Sit & Go, restarted ─────────────────────────────────────────
{
  console.log('Sit & Go: paused, then restarted from the admin page')
  const users = [String(base), String(base + 1), String(base + 2)]
  for (const u of users) await fund(u, 1)
  const created = await api(users[0]!, 'POST', '/api/sngs', { buyInAtom: '1', maxPlayers: 3 })
  const id = (created.data as { id: string }).id
  // Seated but not playing yet: nobody can go out before the break.
  for (const u of users.slice(1)) await api(u, 'POST', `/api/sngs/${id}/register`)
  await until('the table is running', async () => (await q(`SELECT 1 FROM room_registry WHERE table_id = $1 AND status = 'running'`, [id])).length > 0)
  await sleep(1500)

  breakTable(id)
  await until('the gateway pauses the table it cannot bring back', async () =>
    (await q(`SELECT 1 FROM room_registry WHERE table_id = $1 AND status = 'needs_review'`, [id])).length > 0)
  const alerts = await q<{ reason: string }>(`SELECT reason FROM alerts WHERE resolved_at IS NULL AND detail->>'sngId' = $1`, [id])
  check(alerts.length > 0, `an alert is raised (${alerts[0]?.reason ?? 'none'})`)

  const text = await adminPage(page, 'paused-table')
  check(text.includes('Restart table') && text.includes('Refund everyone'), 'the admin page offers Restart and Refund')
  await page.click(`button[data-game="${id}"][data-how="restart"]`)
  await page.waitForTimeout(1500)

  const stop = bots(users)
  await until('the table is dealt again and plays to the end', async () =>
    (await q(`SELECT 1 FROM sngs WHERE id = $1 AND status = 'finished'`, [id])).length > 0, 120_000)
  stop()
  const [game] = await q<{ pool: string; paid: string }>(
    `SELECT s.prize_pool_uatom::text AS pool, SUM(r.payout_uatom)::text AS paid FROM sngs s JOIN sng_registrations r ON r.sng_id = s.id WHERE s.id = $1 GROUP BY s.id`, [id])
  check(game?.pool === '3000000' && game?.paid === '3000000', 'the restarted table paid its 3 ATOM pool', game)
  check((await q(`SELECT 1 FROM alerts WHERE resolved_at IS NULL AND detail->>'sngId' = $1`, [id])).length === 0, 'its alert is closed')
}

// ── 2. A paused tournament, refunded ─────────────────────────────────────────
{
  console.log('Tournament: one table paused, then refunded from the admin page')
  const users = Array.from({ length: 7 }, (_, i) => String(base + 10 + i))
  for (const u of users) await fund(u, 1)
  const created = await api(users[0]!, 'POST', '/api/sngs', { buyInAtom: '1', startsAt: new Date(Date.now() + 8_000).toISOString() })
  const id = (created.data as { id: string }).id
  for (const u of users.slice(1)) await api(u, 'POST', `/api/sngs/${id}/register`)
  const before = await balances(users)
  await until('both first-round tables are running', async () =>
    (await q(`SELECT 1 FROM room_registry rr JOIN sngs s ON s.id::text = rr.sng_id WHERE s.parent_id = $1 AND rr.status = 'running'`, [id])).length === 2)
  const [table] = await q<{ id: string }>(`SELECT id FROM sngs WHERE parent_id = $1 ORDER BY created_at LIMIT 1`, [id])
  const charged = await balances(users)
  check(charged.every((b, i) => b === before[i]! - 1_000_000n), 'every entrant paid 1 ATOM')

  breakTable(table!.id)
  await until('the table is paused', async () =>
    (await q(`SELECT 1 FROM room_registry WHERE table_id = $1 AND status = 'needs_review'`, [table!.id])).length > 0)

  const text = await adminPage(page, 'paused-tournament')
  check(text.includes('Tournament · 7 players'), 'the admin page shows the paused tournament')
  await page.click(`button[data-game="${id}"][data-how="refund"]`)
  await page.waitForTimeout(1500)
  await adminPage(page, 'after-refund')

  check((await balances(users)).every((b, i) => b === before[i]!), 'every entrant has their 1 ATOM back')
  check((await q(`SELECT 1 FROM sngs WHERE id = $1 AND status = 'cancelled'`, [id])).length === 1, 'the tournament is cancelled')
  await until('the gateway closes its other table', async () =>
    (await q(`SELECT 1 FROM room_registry rr JOIN sngs s ON s.id::text = rr.sng_id WHERE s.parent_id = $1 AND rr.status <> 'cancelled'`, [id])).length === 0, 15_000)
}

// Buy-ins held in games still running elsewhere are not in the ledger yet.
const [{ total }] = await q<{ total: string }>(`SELECT (
  COALESCE((SELECT SUM(amount_uatom) FROM ledger_entries), 0)
  + COALESCE((SELECT SUM(prize_pool_uatom) FROM sngs WHERE parent_id IS NULL AND status IN ('starting', 'running', 'needs_review')), 0)
)::text AS total`)
check(total === '0', 'the books balance (ledger + money in play)')
const actions = await q<{ command: string; operator: string }>(`SELECT command, operator FROM admin_actions ORDER BY created_at DESC LIMIT 2`)
check(actions.length === 2 && actions.every(a => a.operator === 'admin page'), 'both actions are in the audit log', actions)

await browser.close()
await db.end()
await closeFund()
console.log(failures === 0 ? 'all good' : `${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
