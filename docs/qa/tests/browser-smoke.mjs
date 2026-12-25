/**
 * Isolated headless Chromium QA smoke test (mobile, desktop, WebGL fallback,
 * full-row menu rule & no-modal-over-modal enforcement).
 * Serves an isolated Vite production build from DIST_DIR and intercepts all
 * /poker/api/* calls with deterministic mock responses (zero live backend/DB).
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const DIST_DIR = process.env.QA_DIST_DIR || '/tmp/meow-qa-dist'
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const SCREENSHOT_DIR = process.env.QA_SCREENSHOT_DIR || ''

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
      let filePath = path.join(rootDir, rel)
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html')
      }
      const ext = path.extname(filePath)
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, url: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function auditLayoutAndRules(page, stepLabel) {
  return page.evaluate((label) => {
    const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth
    const dialogs = document.querySelectorAll('[role="dialog"]').length
    const overlays = document.querySelectorAll('.lg-overlay').length
    const nonRowButtons = []
    const narrowRows = []
    const missingNames = []
    const subtextCount = document.querySelectorAll('.lg-row-sub').length
    const forbiddenTextMatch = (document.body.innerText || '').match(/chihuahua|huahua|faucet|testnet|what is keplr/i)?.[0] ?? null

    for (const btn of document.querySelectorAll('button')) {
      const style = getComputedStyle(btn)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const r = btn.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue

      const accessibleName = (btn.getAttribute('aria-label') || btn.textContent || '').trim()
      if (!accessibleName) {
        missingNames.push({ className: btn.className, html: btn.outerHTML.slice(0, 120) })
      }

      const inTabs = Boolean(btn.closest('.lg-tabs'))
      if (inTabs) continue

      if (!btn.classList.contains('lg-row')) {
        nonRowButtons.push({ text: btn.textContent?.trim(), className: btn.className, width: Math.round(r.width) })
        continue
      }

      const panel = btn.closest('.lg-panel, .lg-dialog, .lg-head--back')
      if (panel) {
        const pr = panel.getBoundingClientRect()
        const ps = getComputedStyle(panel)
        const innerWidth = pr.width - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight) - parseFloat(ps.borderLeftWidth) - parseFloat(ps.borderRightWidth)
        const ratio = innerWidth > 0 ? r.width / innerWidth : 1
        if (ratio < 0.95) {
          narrowRows.push({
            text: btn.textContent?.trim(),
            inHeader: Boolean(btn.closest('.lg-head--back')),
            width: Math.round(r.width),
            containerInnerWidth: Math.round(innerWidth),
            ratio: Number(ratio.toFixed(2)),
          })
        }
      }
    }

    return { label, docOverflow, dialogs, overlays, nonRowButtons, narrowRows, missingNames, subtextCount, forbiddenTextMatch }
  }, stepLabel)
}

async function maybeShot(page, name, step) {
  if (!SCREENSHOT_DIR) return
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-${step}.png`), fullPage: false })
}

async function runProfile(name, url, { viewport, hasTouch, extraArgs, expectWebglFallback, reducedMotion = 'no-preference' }) {
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', ...extraArgs],
  })
  const pageErrors = []
  const consoleErrors = []
  const audits = []

  const mockSngs = [
    { id: 'sng-free-1', buyIn: '0', fee: '0', maxPlayers: 6, registeredCount: 2, status: 'open', botsEnabled: true },
    { id: 'sng-paid-1', buyIn: '1000000', fee: '0', maxPlayers: 6, registeredCount: 1, status: 'open', botsEnabled: false },
  ]
  const mockChess = [
    {
      id: 'chess-free-1', status: 'open', creatorId: 'u2', joinerId: null, botMatch: false,
      whiteUserId: null, blackUserId: null, buyInUatom: '0', feeUatom: '0', prizePoolUatom: '0',
      timeControl: { initialTimeMs: 300_000, incrementMs: 0 }, result: null, winnerId: null, resultReason: null,
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, escrowContract: null, contractSettled: false,
    },
    {
      id: 'chess-paid-1', status: 'open', creatorId: 'u2', joinerId: null, botMatch: false,
      whiteUserId: null, blackUserId: null, buyInUatom: '1000000', feeUatom: '0', prizePoolUatom: '2000000',
      timeControl: { initialTimeMs: 600_000, incrementMs: 0 }, result: null, winnerId: null, resultReason: null,
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, escrowContract: null, contractSettled: false,
    },
  ]

  try {
    const context = await browser.newContext({
      viewport,
      hasTouch,
      isMobile: hasTouch,
      reducedMotion,
    })
    const page = await context.newPage()
    page.on('pageerror', (err) => pageErrors.push(String(err)))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    await page.route('https://fonts.googleapis.com/**', (route) => route.abort())
    await page.route('https://fonts.gstatic.com/**', (route) => route.abort())
    await page.route('**/api/**', async (route) => {
      const reqUrl = route.request().url()
      const method = route.request().method()
      const json = (data, status = 200) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
      if (reqUrl.includes('/api/config')) {
        return json({
          walletEscrowEnabled: false,
          chainId: 'cosmoshub-4',
          rpcUrl: null,
          bech32Prefix: 'cosmos',
          denom: 'uatom',
          coinDenom: 'ATOM',
          chainName: 'Cosmos Hub',
          depositAddress: 'cosmos1mock000000000000000000000000000000',
          withdrawalFeeUatom: 2500,
        })
      }
      if (reqUrl.includes('/api/sngs') && method === 'GET') return json(mockSngs)
      if (reqUrl.endsWith('/api/chess') && method === 'GET') return json(mockChess)
      return json({ error: 'Mocked 404' }, 404)
    })

    // First visit: verify Disclaimer dialog appears (the single allowed modal), then dismiss via full-row "Got it"
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.lg-stage', { timeout: 10_000 })
    await page.waitForTimeout(700)

    const disclaimerVisible = await page.getByRole('dialog').isVisible()
    audits.push(await auditLayoutAndRules(page, 'disclaimer'))
    await maybeShot(page, name, '01-disclaimer')

    await page.getByRole('button', { name: 'Got it' }).click({ timeout: 10_000 })
    await page.waitForTimeout(250)

    const metrics = await page.evaluate(() => {
      const stage = document.querySelector('.lg-stage')
      const poster = document.querySelector('svg.lg-poster')
      return {
        dataLive: stage?.getAttribute('data-live'),
        hasPoster: Boolean(poster),
        posterVisible: poster ? getComputedStyle(poster).opacity !== '0' : false,
      }
    })

    // 1. Poker lobby with full clickable table rows & no network switcher
    await page.getByRole('button', { name: /Free.*Join/i }).waitFor({ timeout: 10_000 })
    const networkBtnCount = await page.getByRole('button', { name: /Network/i }).count()
    audits.push(await auditLayoutAndRules(page, 'poker-lobby'))
    await maybeShot(page, name, '02-poker-lobby')

    // 2. Poker "New table" row -> verify locked Buy-in row with sr-only accessible notice
    await page.getByRole('button', { name: /New table/i }).click({ timeout: 10_000 })
    await page.waitForTimeout(200)
    const paidNotice = await page.getByRole('button', { name: /Buy-in.*Free.*Paid tables are not open yet/i }).isDisabled()
    audits.push(await auditLayoutAndRules(page, 'poker-new-table'))
    await maybeShot(page, name, '03-poker-new-table')

    // Return to Poker list via Back row
    await page.getByRole('button', { name: /New table.*Back/i }).click({ timeout: 10_000 })
    await page.waitForTimeout(200)

    // 3. Switch Poker -> Chess tab & verify full-row match list + "New match"
    const chessBtn = page.getByRole('button', { name: 'Chess' })
    const chessBox = await chessBtn.boundingBox()
    await chessBtn.click({ timeout: 10_000 })
    await page.waitForTimeout(250)
    const chessHeading = await page.locator('h1').textContent()
    audits.push(await auditLayoutAndRules(page, 'chess-lobby'))
    await maybeShot(page, name, '04-chess-lobby')

    await page.getByRole('button', { name: /New match/i }).click({ timeout: 10_000 })
    await page.waitForTimeout(200)
    const chessPaidNotice = await page.getByRole('button', { name: /Buy-in.*Free.*Paid matches are not open yet/i }).isDisabled()
    audits.push(await auditLayoutAndRules(page, 'chess-new-match'))
    await maybeShot(page, name, '05-chess-new-match')

    // 4. Open "How money works" modal (only dialog allowed)
    await page.getByRole('button', { name: 'How money works' }).click({ timeout: 10_000 })
    await page.waitForTimeout(200)
    const modalVisible = await page.getByRole('dialog').isVisible()
    audits.push(await auditLayoutAndRules(page, 'how-money-works'))
    await page.getByRole('button', { name: 'Got it' }).click({ timeout: 10_000 })
    await page.waitForTimeout(200)

    // 5. Click a free Chess match while signed out -> opens Connect screen (no "What is Keplr?")
    await page.getByRole('button', { name: /New match.*Back/i }).click({ timeout: 10_000 })
    await page.getByRole('button', { name: /Free.*Join/i }).click({ timeout: 10_000 })
    await page.getByRole('button', { name: /^Look around$/i }).waitFor({ state: 'visible', timeout: 10_000 })
    const connectVisible = await page.getByRole('button', { name: /^Look around$/i }).isVisible()
    const whatIsKeplrCount = await page.getByRole('button', { name: /What is Keplr/i }).count()
    audits.push(await auditLayoutAndRules(page, 'connect-screen'))
    await maybeShot(page, name, '06-connect')

    // Assertions
    if (pageErrors.length > 0) throw new Error(`${name}: uncaught page errors: ${pageErrors.join('; ')}`)
    if (!metrics.hasPoster) throw new Error(`${name}: missing fallback SVG poster`)
    if (expectWebglFallback && metrics.dataLive !== 'false') {
      throw new Error(`${name}: expected data-live="false" when WebGL is disabled, got ${metrics.dataLive}`)
    }
    if (!disclaimerVisible) throw new Error(`${name}: initial Disclaimer dialog did not appear`)
    if (networkBtnCount !== 0) throw new Error(`${name}: unexpected Network switcher button present`)
    if (whatIsKeplrCount !== 0) throw new Error(`${name}: unexpected "What is Keplr?" button present`)
    if (!paidNotice || !chessPaidNotice) throw new Error(`${name}: missing locked Buy-in sr-only notice when walletEscrowEnabled=false`)
    if (!modalVisible) throw new Error(`${name}: MoneyInfo dialog did not open`)
    if (!connectVisible) throw new Error(`${name}: signed-out join did not open Connect screen`)

    for (const a of audits) {
      if (a.docOverflow > 1) throw new Error(`${name}[${a.label}]: horizontal overflow detected (${a.docOverflow}px)`)
      if (a.dialogs > 1 || a.overlays > 1) throw new Error(`${name}[${a.label}]: modal-over-modal detected (dialogs=${a.dialogs}, overlays=${a.overlays})`)
      if (a.label !== 'disclaimer' && a.label !== 'how-money-works' && (a.dialogs > 0 || a.overlays > 0)) {
        throw new Error(`${name}[${a.label}]: unexpected dialog/overlay outside Disclaimer/MoneyInfo`)
      }
      if (a.nonRowButtons.length > 0) {
        throw new Error(`${name}[${a.label}]: non-row buttons found: ${JSON.stringify(a.nonRowButtons)}`)
      }
      if (a.narrowRows.length > 0) {
        throw new Error(`${name}[${a.label}]: narrow rows found: ${JSON.stringify(a.narrowRows)}`)
      }
      if (a.missingNames.length > 0) {
        throw new Error(`${name}[${a.label}]: buttons without accessible name: ${JSON.stringify(a.missingNames)}`)
      }
      if (a.subtextCount > 0) {
        throw new Error(`${name}[${a.label}]: subtext elements found (${a.subtextCount})`)
      }
      if (a.forbiddenTextMatch) {
        throw new Error(`${name}[${a.label}]: forbidden text found: ${a.forbiddenTextMatch}`)
      }
    }

    return {
      name,
      viewport,
      expectWebglFallback,
      ...metrics,
      chessBox,
      chessHeading,
      audits,
      pageErrors,
      consoleErrors,
    }
  } finally {
    await browser.close()
  }
}

const { server, url } = await startStaticServer(DIST_DIR)
try {
  const results = []
  results.push(await runProfile('mobile-320-webgl-disabled', url, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    extraArgs: ['--disable-gpu', '--disable-webgl', '--disable-webgl2'],
    expectWebglFallback: true,
  }))
  results.push(await runProfile('desktop-1440-webgl-disabled', url, {
    viewport: { width: 1440, height: 900 },
    hasTouch: false,
    extraArgs: ['--disable-gpu', '--disable-webgl', '--disable-webgl2'],
    expectWebglFallback: true,
  }))
  results.push(await runProfile('mobile-390-swiftshader-webgl', url, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    extraArgs: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    expectWebglFallback: false,
  }))
  console.log(JSON.stringify({ ok: true, results }, null, 2))
} finally {
  server.close()
}
