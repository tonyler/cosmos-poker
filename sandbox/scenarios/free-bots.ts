/**
 * Scenario: a player creates a free table with "Add bots" and waits. Bots
 * must take the empty seats, the game must start, and the bots must play
 * poker (bets and raises, not only check and call).
 *
 *   sandbox/sb run sandbox/scenarios/free-bots.ts [--players 4]
 *
 * The player checks or folds over a WebSocket so the bots decide the action.
 * A screenshot of the running table lands in sandbox/.data/shots/.
 */
import { WebSocket } from 'ws'
import { api, token } from '../lib/api.js'
import { launch, openAs, shot } from '../lib/browser.js'

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : def
}
const PLAYERS = Number(arg('players', '4'))
const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4100'
const me = String(930000 + Math.floor(Math.random() * 60000))

let failures = 0
function check(ok: boolean, what: string, detail?: unknown) {
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`)
  if (!ok) failures++
}

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await new Promise(r => setTimeout(r, 1_000))
  }
  throw new Error(`timed out waiting: ${what}`)
}

const created = await api(me, 'POST', '/api/sngs', { buyInAtom: '0', addBots: true, maxPlayers: PLAYERS })
if (!created.ok) throw new Error(`create failed: ${created.status} ${JSON.stringify(created.data)}`)
const sngId = (created.data as { id: string }).id
console.log(`free table ${sngId}, ${PLAYERS} seats, created by ${me}`)

const started = Date.now()
await until('the bots to fill the table', async () => {
  const r = await api(me, 'GET', `/api/sngs/${sngId}`)
  const s = r.data as { status: string; registeredCount?: number }
  return s.status === 'running' || s.status === 'starting'
})
check(true, `${PLAYERS - 1} bots joined and the game started in ${Math.round((Date.now() - started) / 1000)} s`)

// Sit at the table as the player: check when free, otherwise fold.
const botMoves = new Map<string, number>()
const myToken = await token(me)
const myId = ((await api(me, 'GET', '/api/me')).data as { id: string }).id
const ws = new WebSocket(WS_URL)
ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: myToken })))
ws.on('message', raw => {
  const m = JSON.parse(raw.toString())
  if (m.tableId !== sngId) return
  if (m.type === 'event' && m.event.type === 'action' && m.event.userId !== myId) {
    const action = String(m.event.payload?.action)
    botMoves.set(action, (botMoves.get(action) ?? 0) + 1)
  }
  if (m.type !== 'state') return
  if (m.view.actingUserId !== m.view.myUserId) return
  const legal = m.view.legalActions as { action: string }[]
  const pick = legal.find(a => a.action === 'check') ?? legal.find(a => a.action === 'fold')
  if (pick) ws.send(JSON.stringify({ type: 'action', tableId: sngId, action: pick.action, seq: m.seq }))
})

await until('the bots to bet or raise', async () => (botMoves.get('bet') ?? 0) + (botMoves.get('raise') ?? 0) + (botMoves.get('allin') ?? 0) > 0, 120_000)
  .then(() => check(true, `bots bet and raise, not only call: ${JSON.stringify(Object.fromEntries(botMoves))}`))
  .catch(() => check(false, 'bots bet or raise within 2 minutes', Object.fromEntries(botMoves)))

const browser = await launch()
try {
  const session = await openAs(browser, me)
  await session.page.waitForTimeout(3_000)
  console.log(`screenshot: ${await shot(session.page, 'free-bots-table')}`)
} finally {
  await browser.close()
  ws.close()
}

console.log(failures === 0 ? 'PASS' : `FAIL (${failures})`)
process.exit(failures === 0 ? 0 : 1)
