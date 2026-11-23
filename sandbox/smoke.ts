/**
 * Sandbox smoke test: proves the stack works end to end.
 *   1. API health (postgres + redis) through the front door
 *   2. real Telegram-style login for a dedicated smoke user + /api/me
 *   3. gateway WebSocket auth through the /poker/ws proxy
 *   4. headless browser opens the built miniapp as that user and renders the lobby
 *   5. free-table bots fill a table a fresh user opens with bots
 *
 *   sandbox/sb smoke
 */
import { WebSocket } from 'ws'
import { WEB, api, token } from './lib/api.js'
import { launch, openAs, shot, screenText } from './lib/browser.js'

// Dedicated user that never plays, so the check always lands on the lobby.
const SMOKE_USER = '919999'

let failed = 0
async function check(name: string, fn: () => Promise<string | void>) {
  const t = Date.now()
  try {
    const note = await fn()
    console.log(`  ✔ ${name}${note ? ` — ${note}` : ''} (${Date.now() - t}ms)`)
  } catch (err) {
    failed++
    console.log(`  ✘ ${name} — ${(err as Error).message}`)
  }
}

console.log(`sandbox smoke @ ${WEB}`)

await check('API health', async () => {
  const r = await fetch(`${WEB}/poker/health`)
  const body = await r.json() as { ok: boolean; checks: { name: string; ok: boolean }[] }
  if (!body.ok) throw new Error(JSON.stringify(body))
  return body.checks.map(c => `${c.name} ${c.ok ? 'ok' : 'DOWN'}`).join(', ')
})

await check(`login as ${SMOKE_USER} + /api/me`, async () => {
  const r = await api(SMOKE_USER, 'GET', '/api/me')
  if (!r.ok) throw new Error(`HTTP ${r.status} ${JSON.stringify(r.data)}`)
  const me = r.data as { firstName: string; balanceUatom: string }
  return `${me.firstName}, balance ${Number(me.balanceUatom) / 1e6} ATOM`
})

await check('gateway WebSocket auth', async () => {
  const t = await token(SMOKE_USER)
  const ws = new WebSocket(`${WEB.replace('http', 'ws')}/poker/ws`)
  const msg = await new Promise<{ type: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no reply in 5s')), 5000)
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: t })))
    ws.on('message', (d) => { clearTimeout(timer); resolve(JSON.parse(d.toString())) })
    ws.on('close', (code, reason) => { clearTimeout(timer); reject(new Error(`closed ${code} ${reason}`)) })
    ws.on('error', reject)
  })
  ws.close()
  if (msg.type !== 'ready') throw new Error(`expected ready, got ${JSON.stringify(msg)}`)
  return 'ready'
})

await check(`miniapp renders in browser as ${SMOKE_USER}`, async () => {
  const browser = await launch()
  try {
    const s = await openAs(browser, SMOKE_USER)
    await s.page.waitForTimeout(800)
    const text = await screenText(s.page)
    if (!/POKER|Hand #/i.test(text)) throw new Error(`unexpected screen: ${text.slice(0, 200)}`)
    const file = await shot(s.page, 'smoke-lobby')
    if (s.errors.length) throw new Error(`browser errors:\n    ${s.errors.join('\n    ')}`)
    return file
  } finally {
    await browser.close()
  }
})

await check('free-table bots fill a table', async () => {
  // A fresh user each run: the table it opens keeps playing after the check.
  const user = String(918_000_000 + Math.floor(Math.random() * 999_999))
  const created = await api(user, 'POST', '/api/sngs', { buyInAtom: '0', addBots: true, maxPlayers: 2 })
  if (!created.ok) throw new Error(`HTTP ${created.status} ${JSON.stringify(created.data)}`)
  const { id } = created.data as { id: string }
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const r = await api(user, 'GET', `/api/sngs/${id}`)
    const sng = r.data as { status: string; registeredCount: number }
    if (sng.status === 'running') return `seated in ${Math.round((Date.now() - (deadline - 20_000)) / 100) / 10}s`
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error('no bot joined in 20s (sb logs bots, sb logs api)')
})

console.log(failed ? `\n${failed} check(s) failed` : '\nall good')
process.exit(failed ? 1 : 0)
