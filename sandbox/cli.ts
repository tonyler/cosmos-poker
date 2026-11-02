/**
 * Small commands behind sandbox/sb: login-url, initdata, token, api, credit.
 * Run via `sandbox/sb <cmd> …` so the sandbox env is loaded.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { resolveUser } from './lib/users.js'
import { signInitData } from './lib/initdata.js'
import { api, token, WEB } from './lib/api.js'

const [cmd, ...args] = process.argv.slice(2)
const ROOT = path.resolve(import.meta.dirname, '..')

function need(v: string | undefined, usage: string): string {
  if (!v) { console.error(`usage: sandbox/sb ${usage}`); process.exit(2) }
  return v
}

switch (cmd) {
  case 'login-url': {
    const who = need(args[0], 'login-url <user> [sngId]')
    const start = args[1] ? `&start=${encodeURIComponent(args[1])}` : ''
    console.log(`${WEB.replace('127.0.0.1', 'localhost')}/sandbox/login?as=${encodeURIComponent(who)}${start}`)
    break
  }
  case 'initdata': {
    const user = resolveUser(need(args[0], 'initdata <user>'))
    console.log(signInitData(user, process.env.TELEGRAM_BOT_TOKEN!, { startParam: args[1] }))
    break
  }
  case 'token': {
    console.log(await token(need(args[0], 'token <user>')))
    break
  }
  case 'api': {
    const usage = 'api <user> <METHOD> <path> [json-body]'
    const [who, method, p, body] = [need(args[0], usage), need(args[1], usage), need(args[2], usage), args[3]]
    const r = await api(who, method, p, body === undefined ? undefined : JSON.parse(body))
    console.log(`HTTP ${r.status}`)
    console.log(typeof r.data === 'string' ? r.data : JSON.stringify(r.data, null, 2))
    process.exit(r.ok ? 0 : 1)
  }
  case 'credit': {
    const usage = 'credit <user> <atom>'
    const user = resolveUser(need(args[0], usage))
    const atom = Number(need(args[1], usage))
    if (!(atom > 0)) { console.error('atom must be > 0'); process.exit(2) }
    await token(user) // first login creates the user row
    const uatom = String(Math.round(atom * 1_000_000))
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/tsx'), ['scripts/credit.ts', String(user.id), uatom], { cwd: ROOT, stdio: 'inherit' })
    process.exit(r.status ?? 1)
  }
  default:
    console.error(`unknown command ${cmd}`)
    process.exit(2)
}
