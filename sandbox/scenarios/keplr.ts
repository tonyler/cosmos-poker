/**
 * Scenario: the web app with Keplr, outside Telegram, next to a Telegram
 * player at the same table.
 *
 *   sandbox/sb run sandbox/scenarios/keplr.ts
 *
 * The browser gets a stand-in for Keplr (window.keplr) that signs with a real
 * key held by this script, exactly as Keplr's signArbitrary does. The web
 * player connects, gets a deposit, creates a 1 ATOM table that Telegram
 * players join, sees the table, finds withdrawals locked to their wallet,
 * stays signed in across a reload, and is signed out on switching Keplr
 * account. Screenshots land in sandbox/.data/shots/.
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { Secp256k1HdWallet } from '@cosmjs/amino'
import { toBase64 } from '@cosmjs/encoding'
import type { Browser, Page } from 'playwright-core'
import { api, WEB } from '../lib/api.js'
import { fund, closeFund } from '../lib/fund.js'
import { launch, PHONE, shot, screenText, waitReady } from '../lib/browser.js'

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
let failures = 0
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`  ${ok ? '✔' : '✘'} ${what}${!ok && detail !== undefined ? ': ' + JSON.stringify(detail) : ''}`)
  if (!ok) failures++
}

const wallet = await Secp256k1HdWallet.generate(12, { prefix: 'cosmos' })
const [{ address }] = await wallet.getAccounts()
console.log(`web player's wallet: ${address}`)

/** The web app in a plain browser tab (no Telegram), with a stand-in Keplr. */
async function openWeb(browser: Browser): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()) })
  await page.exposeFunction('__keplrSignArbitrary', async (signer: string, data: string) => {
    const { signature } = await wallet.signAmino(signer, {
      chain_id: '', account_number: '0', sequence: '0', fee: { gas: '0', amount: [] }, memo: '',
      msgs: [{ type: 'sign/MsgSignData', value: { signer, data: toBase64(new TextEncoder().encode(data)) } }],
    })
    return signature
  })
  // Plain text, not a function: the script runner rewrites functions with
  // helpers that don't exist inside the page.
  await page.addInitScript({ content: `
    window.keplr = {
      enable: async () => {},
      getKey: async () => ({ bech32Address: ${JSON.stringify(address)} }),
      signArbitrary: (chainId, signer, data) => window.__keplrSignArbitrary(signer, data),
      getOfflineSignerAuto: async () => ({ getAccounts: async () => [] }),
    }` })
  await page.goto(`${WEB}/poker/`)
  await waitReady(page)
  return { page, errors, close: () => context.close() }
}

const browser = await launch()

// ── Connect ───────────────────────────────────────────────────────────────────
console.log('Connect')
let web = await openWeb(browser)
check((await screenText(web.page)).includes('Connect Keplr'), 'outside Telegram, the app asks to connect Keplr')
console.log(`  ${await shot(web.page, 'keplr-connect')}`)
await web.page.getByText('Connect Keplr', { exact: true }).click()
await web.page.getByText('ATOM POKER').first().waitFor()
await web.page.waitForTimeout(800)
const lobby = await screenText(web.page)
check(lobby.includes('Games') && lobby.includes('Deposit'), 'after signing, the lobby; a new wallet starts at 0 (Deposit)')
const [user] = (await db.query(`SELECT id, telegram_id, wallet_address FROM users WHERE wallet_address = $1`, [address])).rows
check(user && user.telegram_id === null, 'the account is the wallet (no Telegram id)')

// ── Deposit lands (as the chain watcher would credit it), then play ─────────
console.log('Same table as Telegram players')
await db.query(
  `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
   SELECT $1::uuid, 5000000, 'deposit', 'keplr-scenario:' || $1::text UNION ALL
   SELECT id, -5000000, 'deposit', 'keplr-scenario:' || $1::text || ':house' FROM users WHERE telegram_id = 0`,
  [user.id],
)
await web.page.reload()
await waitReady(web.page)
await web.page.waitForTimeout(800)
// The wallet: withdrawals go back to the connected wallet.
await web.page.getByLabel('Wallet').click()
await web.page.getByText('Withdraw', { exact: true }).first().click()
await web.page.waitForTimeout(800)
const walletText = await screenText(web.page)
console.log(`  ${await shot(web.page, 'keplr-withdraw')}`)
check(walletText.includes(address) && !walletText.includes('cosmos1…'), 'withdrawals go to the connected wallet (no address to type)')
check(walletText.includes('Disconnect'), 'a Disconnect button')
await web.page.getByText('Deposit', { exact: true }).first().click()
await web.page.waitForTimeout(500)
console.log(`  ${await shot(web.page, 'keplr-deposit')}`)
check((await screenText(web.page)).includes('Amount') && !(await screenText(web.page)).includes('Memo'), 'deposit is an amount for Keplr to send (no address or memo to copy)')
await web.page.getByText('‹').first().click().catch(() => {})
await web.page.goto(`${WEB}/poker/`)
await waitReady(web.page)
await web.page.waitForTimeout(800)

await web.page.getByText('Create', { exact: true }).click()
await web.page.getByLabel('Buy-in in ATOM').fill('1')
await web.page.getByText('4', { exact: true }).click()
await web.page.getByText('Create table', { exact: true }).click()
await web.page.waitForTimeout(1500)
const token = await web.page.evaluate(() => localStorage.getItem('atom-poker:session'))
const games = (await fetch(`${WEB}/poker/api/sngs`, { headers: { authorization: `Bearer ${token}` } }).then(r => r.json())) as { id: string; myRegistered: boolean; startsAt: string | null }[]
const table = games.find(g => g.myRegistered && !g.startsAt)
check(Boolean(table), 'the web player created a 1 ATOM table')

const base = 960000 + Math.floor(Math.random() * 30000)
const telegramPlayers = [String(base), String(base + 1), String(base + 2)]
const telegramPlayer = telegramPlayers[0]!
for (const p of telegramPlayers) {
  await fund(p, 1)
  const joined = await api(p, 'POST', `/api/sngs/${table!.id}/register`)
  if (!joined.ok) check(false, 'Telegram players join it', joined.data)
}
await web.page.locator('[data-testid="action-bar"], [data-testid="action-check"], [data-testid="action-call"]').first().waitFor({ timeout: 20_000 }).catch(() => {})
await web.page.waitForTimeout(1500)
console.log(`  ${await shot(web.page, 'keplr-table')}`)
const me = await fetch(`${WEB}/poker/api/me`, { headers: { authorization: `Bearer ${token}` } }).then(r => r.json()) as { activeGameId: string | null; balanceUatom: string }
check(me.activeGameId === table!.id, 'the web player is seated at the table with three Telegram players')
check(me.balanceUatom === '4000000', 'the 1 ATOM buy-in came from the deposited balance', me.balanceUatom)

// ── Coming back later: the saved session skips Connect ──────────────────────
console.log('Reload')
await web.page.reload()
await waitReady(web.page)
await web.page.waitForTimeout(1500)
check(!(await screenText(web.page)).includes('Connect Keplr'), 'reloading, the saved session skips Connect (back at the table)')

// ── Switching Keplr account signs out ─────────────────────────────────────────
await web.page.evaluate(() => window.dispatchEvent(new Event('keplr_keystorechange')))
await web.page.waitForTimeout(2500)
check((await screenText(web.page)).includes('Connect Keplr'), 'switching Keplr account signs out')
check(web.errors.length === 0, 'no app errors', web.errors.slice(0, 3))

// ── The deposit code (CosmJS, loaded on demand) runs in the browser ──────────
const dist = process.env.SANDBOX_UI_DIST!
const lazy = fs.readdirSync(path.join(dist, 'assets')).filter(f => f.endsWith('.js'))
  .find(f => fs.readFileSync(path.join(dist, 'assets', f), 'utf8').includes('SigningStargateClient') && !fs.readFileSync(path.join(dist, 'index.html'), 'utf8').includes(f))
const loaded = await web.page.evaluate(async (file) => {
  try { const m = await import(`/poker/assets/${file}`); return Object.keys(m).length > 0 ? 'ok' : 'empty' } catch (e) { return String(e) }
}, lazy)
check(loaded === 'ok', 'the Keplr deposit code loads in the browser', loaded)
await web.close()

// The Telegram player's side is unchanged: no wallet, a stored balance.
const tg = (await api(telegramPlayer, 'GET', '/api/me')).data as { walletAddress: string | null; telegramId: number | null }
check(tg.walletAddress === null && tg.telegramId !== null, 'the Telegram player has no wallet: Telegram account, stored balance')

await sleep(0)
await browser.close()
await db.end()
await closeFund()
console.log(failures === 0 ? 'all good' : `${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
