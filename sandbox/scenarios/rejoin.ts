/**
 * Scenario: a player closes the app and opens it again a few seconds later,
 * at a Sit & Go table and in a tournament. The player is the real miniapp in
 * a browser; everyone else is a WebSocket bot that checks or calls.
 *
 *   sandbox/sb run sandbox/scenarios/rejoin.ts [--away 5]
 *
 * Each time: wait until it is the player's turn, close the app, wait --away
 * seconds, open it with no link (as from the bot's menu button), and check
 * the player is back at the table, still in the hand, not sat out, and can act.
 */
import { execSync } from 'node:child_process'
import { addressOf } from '../lib/wallet.js'
import { resolveUser } from '../lib/users.js'
import WebSocket from 'ws'
import type { Page } from 'playwright-core'
import { api, token } from '../lib/api.js'
import { launch, openAs, shot, screenText } from '../lib/browser.js'

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : def
}
const AWAY_S = Number(arg('away', '5'))
const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4100'
const REDIS_PORT = process.env.SANDBOX_REDIS_PORT ?? '6390'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

let failures = 0
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? '✔' : '✘'} ${what}`)
  if (!ok) failures++
}

/** Bots that check or call whenever it is their turn, at any table they're seated at. */
function bots(users: string[]): () => void {
  const sockets: WebSocket[] = []
  for (const user of users) {
    void token(user).then((t) => {
      const ws = new WebSocket(WS_URL)
      sockets.push(ws)
      let last = ''
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: t })))
      ws.on('error', () => {})
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString())
        if (m.type !== 'state' || m.view.actingUserId !== m.view.myUserId) return
        const key = `${m.tableId}:${m.seq}`
        if (key === last) return
        last = key
        const legal = m.view.legalActions as { action: string }[]
        const pick = legal.find(a => a.action === 'check') ?? legal.find(a => a.action === 'call')
        if (pick) setTimeout(() => ws.send(JSON.stringify({ type: 'action', tableId: m.tableId, action: pick.action, seq: m.seq })), 400)
      })
    })
  }
  return () => { for (const ws of sockets) ws.close() }
}

type Seat = { userId: string; missedTurns?: number; status: string }
type Snap = { actingUserId: string | null; handNumber: number; players: Seat[] }

/** The game as the table engine has it: the gateway's snapshot, saved every 5 s. */
function snapshot(tableId: string): Snap | null {
  const raw = execSync(`redis-cli -p ${REDIS_PORT} --raw GET room:snapshot:${tableId}`, { encoding: 'utf8' }).trim()
  return raw ? JSON.parse(raw) as Snap : null
}

async function me(user: string) {
  return (await api(user, 'GET', '/api/me')).data as { id: string; activeGameId: string | null }
}

async function myTurn(page: Page, timeoutMs = 120_000) {
  await page.locator('[data-testid="action-check"], [data-testid="action-call"]').first().waitFor({ timeout: timeoutMs })
}

const browser = await launch()
const base = 940000 + Math.floor(Math.random() * 50000)

// ── A Sit & Go table ────────────────────────────────────────────────────────
{
  console.log('Sit & Go, 3 players')
  const [player, ...others] = [String(base), String(base + 1), String(base + 2)]
  const created = await api(player, 'POST', '/api/sngs', { buyInAtom: '0', maxPlayers: 3 })
  const id = (created.data as { id: string }).id
  for (const u of others) await api(u, 'POST', `/api/sngs/${id}/register`)
  const stop = bots(others)
  const { id: userId } = await me(player)
  await leaveAndReturn(userId, player, 'table')
  stop()
}

// ── A tournament ────────────────────────────────────────────────────────────
{
  console.log('Tournament, 7 players')
  const users = Array.from({ length: 7 }, (_, i) => String(base + 10 + i))
  const [player, ...others] = users
  const created = await api(player!, 'POST', '/api/sngs', { buyInAtom: '0', startsAt: new Date(Date.now() + 12_000).toISOString() })
  const id = (created.data as { id: string }).id
  for (const u of others) await api(u, 'POST', `/api/sngs/${id}/register`)
  const stop = bots(others)
  const { id: userId } = await me(player!)
  await leaveAndReturn(userId, player!, 'tournament')
  stop()
}

/** Leave on my turn, come back after AWAY_S with no link, and act. */
async function leaveAndReturn(userId: string, player: string, label: string) {
  const read = (tableId: string) => {
    const s = snapshot(tableId)
    return s && { actingUserId: s.actingUserId, handNumber: s.handNumber, me: s.players.find(p => p.userId === userId)! }
  }
  // Snapshots lag up to 5 s: wait for one that shows what we expect.
  const waitSnapshot = async (tableId: string, ok: (s: ReturnType<typeof read>) => boolean) => {
    for (let i = 0; i < 40; i++) {
      const s = read(tableId)
      if (ok(s)) return s
      await sleep(500)
    }
    return read(tableId)
  }
  let s = await openAs(browser, player)
  await myTurn(s.page)
  const tableId = (await me(player)).activeGameId
  check(Boolean(tableId), `${label}: seated at a table`)
  const before = await waitSnapshot(tableId!, (x) => x?.actingUserId === userId)
  check(before?.actingUserId === userId, `${label}: it's my turn when I close the app`)

  await s.context.close()
  const closedAt = Date.now()
  await sleep(AWAY_S * 1000)

  s = await openAs(browser, player)
  await s.page.locator('[data-testid="action-check"], [data-testid="action-call"]').first().waitFor({ timeout: 10_000 }).catch(() => {})
  const reopenS = ((Date.now() - closedAt) / 1000).toFixed(1)
  const after = await waitSnapshot(tableId!, () => true)
  const text = await screenText(s.page)
  console.log(`  reopened ${reopenS}s after closing: ${await shot(s.page, `rejoin-${label}`)}`)
  check((await me(player)).activeGameId === tableId, `${label}: still seated at the same table`)
  check(after?.handNumber === before?.handNumber && after?.actingUserId === userId, `${label}: still my turn in the same hand`)
  check((after?.me.missedTurns ?? 0) === 0, `${label}: not sat out`)
  check(!text.includes("I'm back"), `${label}: no "I'm back" button`)
  const button = s.page.locator('[data-testid="action-check"], [data-testid="action-call"]').first()
  check(await button.isVisible().catch(() => false), `${label}: my action buttons are showing`)
  await button.click().catch(() => {})
  const acted = await waitSnapshot(tableId!, (x) => x?.actingUserId !== userId || x?.handNumber !== before?.handNumber)
  check(acted?.actingUserId !== userId || acted?.handNumber !== before?.handNumber, `${label}: my action went through`)
  check(s.errors.length === 0, `${label}: no app errors${s.errors.length ? ': ' + s.errors.join(' | ') : ''}`)
  await s.context.close()
}

// ── Between tournament rounds ───────────────────────────────────────────────
{
  console.log('Tournament, between rounds')
  const users = Array.from({ length: 7 }, (_, i) => String(base + 20 + i))
  const [player, ...others] = users
  const created = await api(player!, 'POST', '/api/sngs', { buyInAtom: '0', startsAt: new Date(Date.now() + 8_000).toISOString() })
  const id = (created.data as { id: string }).id
  for (const u of others) await api(u, 'POST', `/api/sngs/${id}/register`)
  // The player's table-mates never show up, so the player wins that table
  // (on time) while the other table, all bots, keeps playing.
  let tableId: string | null = null
  while (!tableId) { await sleep(1000); tableId = (await me(player!)).activeGameId }
  const mateAddresses = execSync(`psql "${process.env.DATABASE_URL}" -At -c "SELECT u.wallet_address FROM sng_registrations r JOIN users u ON u.id = r.user_id WHERE r.sng_id = '${tableId}'"`, { encoding: 'utf8' }).trim().split('\n')
  const mates: string[] = []
  for (const u of users) if (mateAddresses.includes(await addressOf(resolveUser(u)))) mates.push(u)
  const stopPlayer = bots([player!])
  const stopOthers = bots(others.filter(u => !mates.includes(u)))
  console.log(`  my table has ${mates.length} players; waiting for it to finish`)
  let info: { myTableId?: string | null; myFinishPlace?: number | null; tablesLeft?: number; status: string } = { status: 'running' }
  for (let i = 0; i < 300; i++) {
    info = (await api(player!, 'GET', `/api/sngs/${id}`)).data as typeof info
    if (!info.myTableId && (info.tablesLeft ?? 0) > 0) break
    await sleep(1000)
  }
  stopPlayer()
  check(!info.myTableId && info.myFinishPlace == null && (info.tablesLeft ?? 0) > 0, `between rounds: I won my table and wait for ${info.tablesLeft} more`)

  const s = await openAs(browser, player!)
  await s.page.waitForTimeout(2000)
  const text = await screenText(s.page)
  console.log(`  reopened: ${await shot(s.page, 'rejoin-between-rounds')} | ${text.replace(/\n/g, ' / ')}`)
  check(text.includes('Waiting for'), 'between rounds: the app opens on my tournament')
  await s.context.close()
  stopOthers()
}

await browser.close()
console.log(failures === 0 ? 'all good' : `${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
