/**
 * Scenario: a real multi-table tournament, start to payout. Fresh players
 * register, the tournament starts on time, and every player goes all-in on
 * every turn over the gateway WebSocket, so each table ends in a few hands.
 * Screenshots of the waiting room land in sandbox/.data/shots/.
 *
 *   sandbox/sb run sandbox/scenarios/tournament.ts [--players 7] [--absent 0] [--buyin 1] [--start 65]
 *
 * --start is seconds from now. Seven players makes two tables and a final.
 * --absent registers that many players who never show up: they time out,
 * sit out, and a table left with only them still ends.
 */
import WebSocket from 'ws'
import { api, token } from '../lib/api.js'
import { fund, closeFund } from '../lib/fund.js'
import { launch, openAs, shot, screenText } from '../lib/browser.js'

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : def
}
const PLAYERS = Number(arg('players', '7'))
const BUYIN = arg('buyin', '1')
const START_IN = Number(arg('start', '65'))
const ABSENT = Number(arg('absent', '0'))
const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4100'

type Info = { status: string; registeredCount: number; myTableId?: string | null; myFinishPlace?: number | null; myPayoutUatom?: string; prize_pool_uatom: string }

const base = 930000 + Math.floor(Math.random() * 60000)
const ids = Array.from({ length: PLAYERS }, (_, i) => String(base + i))

for (const user of ids) await fund(user, Number(BUYIN))
const created = await api(ids[0]!, 'POST', '/api/sngs', { buyInAtom: BUYIN, startsAt: new Date(Date.now() + START_IN * 1000).toISOString() })
if (!created.ok) throw new Error(`create failed: ${created.status} ${JSON.stringify(created.data)}`)
const id = (created.data as { id: string }).id
console.log(`tournament ${id}, buy-in ${BUYIN} ATOM, starts in ${START_IN}s`)
for (const user of ids.slice(1)) {
  const r = await api(user, 'POST', `/api/sngs/${id}/register`)
  if (!r.ok) throw new Error(`register ${user} failed: ${r.status} ${JSON.stringify(r.data)}`)
}
console.log(`${PLAYERS} players registered, ${ABSENT} of them never show up: ${ids.slice(0, ABSENT).join(', ')}`)

// Every player: one socket for the whole tournament; the gateway seats it at
// each new table. Shove whenever it's our turn. Like the app, reconnect when
// the gateway goes away (a restart, say).
let done = false
const sockets: WebSocket[] = []
await Promise.all(ids.slice(ABSENT).map(async (user) => {
  const t = await token(user)
  let last = ''
  const connect = () => {
    const ws = new WebSocket(WS_URL)
    sockets.push(ws)
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: t })))
    ws.on('error', () => {})
    ws.on('close', () => { if (!done) setTimeout(connect, 1000) })
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.type !== 'state' || m.view.actingUserId !== m.view.myUserId) return
      const key = `${m.tableId}:${m.seq}`
      if (key === last) return
      last = key
      const legal = m.view.legalActions as { action: string; maxAmount?: number }[]
      const pick = legal.find(a => a.action === 'allin') ?? legal.find(a => a.action === 'call') ?? legal.find(a => a.action === 'check')
      if (pick) setTimeout(() => ws.send(JSON.stringify({ type: 'action', tableId: m.tableId, action: pick.action, seq: m.seq })), 150)
    })
  }
  connect()
}))

const browser = await launch()
const watcher = await openAs(browser, ids[ids.length - 1]!, { start: id })
await watcher.page.waitForTimeout(1500)
console.log('before start:', await shot(watcher.page, 'tournament-before'), '|', (await screenText(watcher.page)).replace(/\n/g, ' / '))

const info = async (user: string) => (await api(user, 'GET', `/api/sngs/${id}`)).data as Info
let lastLine = ''
let shotOut = false
const deadline = Date.now() + (START_IN + 600) * 1000
while (Date.now() < deadline) {
  const all = await Promise.all(ids.map(info))
  const seated = all.filter(i => i.myTableId).length
  const out = all.filter(i => i.myFinishPlace != null).length
  const line = `${all[0]!.status} · seated ${seated} · placed ${out}/${PLAYERS}`
  if (line !== lastLine) console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`)
  lastLine = line
  const loser = ids.find((_, i) => all[i]!.status === 'running' && all[i]!.myFinishPlace != null)
  if (loser && !shotOut) {
    shotOut = true
    const s = await openAs(browser, loser, { start: id })
    await s.page.waitForTimeout(1500)
    console.log('knocked out:', await shot(s.page, 'tournament-out'), '|', (await screenText(s.page)).replace(/\n/g, ' / '))
  }
  if (all[0]!.status === 'finished' || all[0]!.status === 'needs_review' || all[0]!.status === 'cancelled') break
  await new Promise(r => setTimeout(r, 3000))
}

const results = await Promise.all(ids.map(async (user) => ({ user, ...(await info(user)) })))
results.sort((a, b) => (a.myFinishPlace ?? 99) - (b.myFinishPlace ?? 99))
for (const r of results) console.log(`  ${r.myFinishPlace ?? '?'}. ${r.user}  +${Number(r.myPayoutUatom ?? 0) / 1e6} ATOM`)
const paid = results.reduce((sum, r) => sum + BigInt(r.myPayoutUatom ?? '0'), 0n)
console.log(`status ${results[0]!.status}; prize pool ${Number(results[0]!.prize_pool_uatom) / 1e6} ATOM; paid ${Number(paid) / 1e6} ATOM`)

const winner = results[0]!.user
const w = await openAs(browser, winner, { start: id })
await w.page.waitForTimeout(1500)
console.log('winner:', await shot(w.page, 'tournament-winner'), '|', (await screenText(w.page)).replace(/\n/g, ' / '))

done = true
for (const ws of sockets) ws.close()
await browser.close()
await closeFund()
