/**
 * Screenshot the miniapp as a fake user.
 *
 *   sandbox/sb shot alice
 *   sandbox/sb shot bob --click Wallet --wait 800 --out /tmp/wallet.png
 *   sandbox/sb shot carol --start <sngId> --text
 *
 * Options:
 *   --click <text>   click the first element with exactly this text, else containing it (repeatable, in order)
 *   --wait <ms>      wait after loading / after each click (default 600)
 *   --start <id>     Telegram start_param deep link (an SNG id)
 *   --out <file>     output path (default sandbox/.data/shots/<user>-<time>.png)
 *   --full           full-page screenshot
 *   --wide           desktop viewport (1280x800) instead of a phone
 *   --text           also print the visible screen text
 */
import { launch, openAs, shot, screenText } from './lib/browser.js'

const args = process.argv.slice(2)
const who = args.shift()
if (!who) { console.error('usage: sandbox/sb shot <user> [--click text]… [--wait ms] [--start id] [--out file] [--full] [--wide] [--text]'); process.exit(2) }

const clicks: string[] = []
let wait = 600, start: string | undefined, out: string | undefined, full = false, wide = false, text = false
for (let i = 0; i < args.length; i++) {
  switch (args[i]) {
    case '--click': clicks.push(args[++i]); break
    case '--wait': wait = Number(args[++i]); break
    case '--start': start = args[++i]; break
    case '--out': out = args[++i]; break
    case '--full': full = true; break
    case '--wide': wide = true; break
    case '--text': text = true; break
    default: console.error(`unknown option ${args[i]}`); process.exit(2)
  }
}

const browser = await launch()
try {
  const s = await openAs(browser, who, { start, viewport: wide ? { width: 1280, height: 800 } : undefined })
  await s.page.waitForTimeout(wait)
  for (const c of clicks) {
    const exact = s.page.getByText(c, { exact: true })
    await ((await exact.count()) > 0 ? exact : s.page.getByText(c, { exact: false })).first().click()
    await s.page.waitForTimeout(wait)
  }
  console.log(await shot(s.page, who, { fullPage: full, out }))
  if (text) console.log('\n--- screen text ---\n' + await screenText(s.page))
  if (s.errors.length) console.log('\n--- browser errors ---\n' + s.errors.join('\n'))
} finally {
  await browser.close()
}
