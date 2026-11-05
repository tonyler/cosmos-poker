/**
 * Scenario: two fresh players sit a real-money heads-up SNG and play through
 * the miniapp UI in two phone-sized browsers (check/call down until the first
 * showdown, or --actions taps). The game keeps running afterwards on turn
 * timeouts; `sb reset` clears it.
 *
 *   sandbox/sb run sandbox/scenarios/heads-up.ts [--buyin 1] [--actions 12]
 *
 * Uses brand-new numeric user ids each run, so it never collides with
 * whatever alice/bob are doing. Screenshots land in sandbox/.data/shots/.
 * Copy this file as a starting point for new scenarios.
 */
import { api } from '../lib/api.js'
import { fund, closeFund } from '../lib/fund.js'
import { launch, openAs, shot, screenText, type Session } from '../lib/browser.js'

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : def
}
const BUYIN = arg('buyin', '1')
const MAX_ACTIONS = Number(arg('actions', '12'))

const base = 920000 + Math.floor(Math.random() * 70000)
const [p1, p2] = [String(base), String(base + 1)]

for (const p of [p1, p2]) await fund(p, Number(BUYIN))
const created = await api(p1, 'POST', '/api/sngs', { buyInAtom: BUYIN, maxPlayers: 2 })
if (!created.ok) throw new Error(`create failed: ${created.status} ${JSON.stringify(created.data)}`)
const sngId = (created.data as { id: string }).id
console.log(`SNG ${sngId} created by ${p1} (buy-in ${BUYIN} ATOM)`)

const reg = await api(p2, 'POST', `/api/sngs/${sngId}/register`)
if (!reg.ok) throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.data)}`)
console.log(`${p2} registered → ${JSON.stringify(reg.data)}`)

const browser = await launch()
try {
  const players: Session[] = [await openAs(browser, p1), await openAs(browser, p2)]
  // Both should auto-navigate to the table (me.activeGameId).
  await Promise.all(players.map(s => s.page.locator('[data-testid^="action-"]').first()
    .or(s.page.getByText(/waiting/i).first()).waitFor({ timeout: 20_000 }).catch(() => {})))
  for (const s of players) console.log('table view:', await shot(s.page, `heads-up-${s.user.id}-start`))

  let actions = 0
  while (actions < MAX_ACTIONS) {
    let acted = false
    for (const s of players) {
      const buttons = s.page.locator('[data-testid^="action-"]')
      if (!(await buttons.count())) continue
      const prefer = ['action-check', 'action-call', 'action-fold']
      for (const id of prefer) {
        const b = s.page.getByTestId(id)
        if (await b.count()) {
          await b.click()
          if (id === 'action-fold') await b.click() // fold needs a confirm tap
          console.log(`  ${s.user.first_name}: ${id.slice(7)}`)
          acted = true
          actions++
          break
        }
      }
      await s.page.waitForTimeout(300)
    }
    if (!acted) await players[0].page.waitForTimeout(500)
    if (/result|winner|you won|finished/i.test(await screenText(players[0].page))) break
  }

  for (const s of players) console.log('after play:', await shot(s.page, `heads-up-${s.user.id}-end`))
  const errs = players.flatMap(s => s.errors.map(e => `${s.user.first_name} ${e}`))
  if (errs.length) console.log('browser errors:\n  ' + errs.join('\n  '))
  console.log(`played ${actions} actions`)
} finally {
  await browser.close()
  await closeFund()
}
