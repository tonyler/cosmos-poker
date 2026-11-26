/**
 * Playwright helpers: open the real web app as a fake wallet user in a
 * phone-sized viewport, collect console errors, take screenshots.
 *
 *   const browser = await launch()
 *   const alice = await openAs(browser, 'alice')
 *   await alice.page.getByText('Wallet').click()
 *   console.log(await shot(alice.page, 'alice-wallet'))
 */
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
// Types only: the preinstalled `playwright` is loaded at runtime (playwright-core never downloads browsers).
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { resolveUser } from './users.js'
import { WEB } from './api.js'

const STATE = process.env.SANDBOX_STATE ?? path.resolve(import.meta.dirname, '../.data')
export const SHOTS = path.join(STATE, 'shots')

function loadPlaywright(): typeof import('playwright-core') {
  const req = createRequire(import.meta.url)
  try { return req('playwright') } catch { /* fall through to global install */ }
  const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim()
  return req(path.join(globalRoot, 'playwright'))
}

export async function launch(opts: { headless?: boolean } = {}): Promise<Browser> {
  return loadPlaywright().chromium.launch({ headless: opts.headless ?? true })
}

export interface Session {
  user: ReturnType<typeof resolveUser>
  context: BrowserContext
  page: Page
  /** console errors + uncaught page errors seen so far */
  errors: string[]
}

export const PHONE = { width: 390, height: 844 }

/** Open the app signed in as a fake user (real wallet sign-in, session saved like Keplr's). */
export async function openAs(
  browser: Browser,
  who: string,
  opts: { start?: string; viewport?: { width: number; height: number }; waitReady?: boolean } = {},
): Promise<Session> {
  const user = resolveUser(who)
  const context = await browser.newContext({
    viewport: opts.viewport ?? PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (m) => {
    // External hosts (Google Fonts, robohash avatars) are unreachable from the sandbox; not app errors.
    if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL_CONNECTION_FAILED')) errors.push(`[console] ${m.text()}`)
  })
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))
  page.on('response', (r) => {
    if (r.status() >= 400 && new URL(r.url()).port === new URL(WEB).port) errors.push(`[http ${r.status()}] ${r.request().method()} ${new URL(r.url()).pathname}`)
  })
  const start = opts.start ? `&start=${encodeURIComponent(opts.start)}` : ''
  await page.goto(`${WEB}/sandbox/login?as=${encodeURIComponent(who)}${start}`)
  if (opts.waitReady !== false) {
    await waitReady(page)
    if ((await page.locator('body').innerText()).includes('Connect Keplr')) throw new Error(`signing in as ${who} did not stick: the app asks to connect Keplr`)
  }
  return { user, context, page, errors }
}

/** Wait until the app is past its "Loading..." splash. Throws with the init error if login failed. */
export async function waitReady(page: Page, timeoutMs = 20_000): Promise<void> {
  await page.waitForFunction(() => {
    const t = document.body?.innerText.trim() ?? ''
    return t.length > 0 && !/^Loading\.*$/.test(t)
  }, undefined, { timeout: timeoutMs })
  const text = (await page.locator('body').innerText()).trim()
  if (/Authentication failed|Failed to initialize|HTTP \d{3}/.test(text) && text.length < 300) {
    throw new Error(`miniapp init failed: ${text}`)
  }
}

/** Screenshot to sandbox/.data/shots/<name>-<time>.png; returns the path. */
export async function shot(page: Page, name: string, opts: { fullPage?: boolean; out?: string } = {}): Promise<string> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const file = opts.out ?? path.join(SHOTS, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`)
  await page.screenshot({ path: file, fullPage: opts.fullPage ?? false })
  return file
}

/** Visible text of the page, collapsed — a cheap way to "read" a screen in scripts. */
export async function screenText(page: Page): Promise<string> {
  return (await page.locator('body').innerText()).replace(/\n{2,}/g, '\n').trim()
}
