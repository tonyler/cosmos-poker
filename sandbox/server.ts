/**
 * Sandbox front door. Mirrors the production nginx layout on one port:
 *
 *   /poker/            → built miniapp (static, SPA fallback)
 *   /poker/api/*       → API            (prefix /poker stripped)
 *   /poker/health*     → API health
 *   /poker/ws          → gateway WebSocket
 *
 * plus fake wallets (each fake user has a fixed key, signing like Keplr):
 *
 *   /                          → launcher page (pick a fake user)
 *   /sandbox/login?as=alice    → signs in with alice's wallet, opens /poker/ signed in
 *   /sandbox/token?as=alice    → { user, address, token } for scripted API clients
 *
 * Env: SANDBOX_WEB_PORT, PORT (API), GATEWAY_WS_PORT, SANDBOX_UI_DIST
 */
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { USERS, resolveUser } from './lib/users.js'
import { walletLogin } from './lib/wallet.js'

const WEB_PORT = Number(process.env.SANDBOX_WEB_PORT ?? 8088)
const API_PORT = Number(process.env.PORT ?? 3100)
const GW_PORT = Number(process.env.GATEWAY_WS_PORT ?? 4100)
const DIST = process.env.SANDBOX_UI_DIST ?? path.resolve(import.meta.dirname, '.data/miniapp-dist')
const BASE = '/poker'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.webm': 'video/webm',
  '.map': 'application/json', '.txt': 'text/plain',
}

function send(res: http.ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(body)
}

function proxyHttp(req: http.IncomingMessage, res: http.ServerResponse, targetPath: string) {
  const upstream = http.request(
    // A fresh connection per request: a reused one can be closed by the API at
    // the moment it is reused, which drops the client's request.
    { host: '127.0.0.1', port: API_PORT, method: req.method, path: targetPath, headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` }, agent: false },
    (up) => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res) },
  )
  upstream.on('error', (err) => send(res, 502, `sandbox: API unreachable on :${API_PORT} (${err.message}). Run: sandbox/sb status`))
  req.pipe(upstream)
}

function serveStatic(res: http.ServerResponse, urlPath: string) {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    return send(res, 503, 'sandbox: miniapp not built. Run: sandbox/sb build-ui')
  }
  const rel = decodeURIComponent(urlPath.slice(BASE.length)).replace(/^\/+/, '')
  let file = path.resolve(DIST, rel)
  if (!file.startsWith(DIST)) return send(res, 403, 'forbidden')
  if (!rel || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html')
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
  fs.createReadStream(file).pipe(res)
}

function launcherPage(): string {
  const rows = Object.entries(USERS).map(([name, u]) =>
    `<li><a href="/sandbox/login?as=${name}">${u.first_name}</a> <small>id ${u.id}</small></li>`).join('')
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Poker sandbox</title><style>body{font-family:system-ui;background:#0d0b1e;color:#ddd;padding:24px}
a{color:#8ab4f8;font-size:18px}li{margin:10px 0}small{color:#888;margin-left:8px}</style></head><body>
<h2>Poker sandbox: fake wallet login</h2><p>Open the mini app as:</p><ul>${rows}</ul>
<p><small>Any numeric id works too: /sandbox/login?as=123456. Add &amp;start=&lt;sngId&gt; to open a game link.</small></p>
</body></html>`
}

/** The API, called directly (no /poker prefix). */
async function apiCall(method: string, apiPath: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${API_PORT}${apiPath}`, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data: unknown = text
  try { data = JSON.parse(text) } catch { /* not json */ }
  return { ok: res.ok, status: res.status, data }
}

/** Store the session where the web app keeps it, then open the app. */
function signedInPage(token: string, startParam: string | undefined): string {
  const target = `${BASE}/${startParam ? `?game=${encodeURIComponent(startParam)}` : ''}`
  return `<!doctype html><script>localStorage.setItem('atom-poker:session', ${JSON.stringify(token)});location.replace(${JSON.stringify(target)})</script>`
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const p = url.pathname
  try {
    if (p === '/' || p === '/sandbox' || p === '/sandbox/') return send(res, 200, launcherPage(), 'text/html; charset=utf-8')

    if (p === '/sandbox/login' || p === '/sandbox/token') {
      const user = resolveUser(url.searchParams.get('as') ?? 'alice')
      const startParam = url.searchParams.get('start') ?? undefined
      const { token, address } = await walletLogin(apiCall, user)
      if (p === '/sandbox/token') return send(res, 200, JSON.stringify({ user, address, token }), 'application/json')
      return send(res, 200, signedInPage(token, startParam), 'text/html; charset=utf-8')
    }

    if (p.startsWith(`${BASE}/api/`) || p.startsWith(`${BASE}/health`)) {
      return proxyHttp(req, res, (req.url ?? '').slice(BASE.length))
    }
    if (p.startsWith('/api/') || p.startsWith('/health')) return proxyHttp(req, res, req.url ?? '/')

    if (p === BASE) { res.writeHead(302, { location: `${BASE}/` }); return res.end() }
    if (p.startsWith(`${BASE}/`)) return serveStatic(res, p)

    return send(res, 404, 'sandbox: not found')
  } catch (err) {
    return send(res, 400, `sandbox: ${(err as Error).message}`)
  }
})

// WebSocket: raw TCP tunnel to the gateway (it ignores the path).
server.on('upgrade', (req, socket, head) => {
  const p = (req.url ?? '').split('?')[0]
  if (p !== `${BASE}/ws` && p !== '/ws') return socket.destroy()
  const upstream = net.connect(GW_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} / HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i]
      lines.push(`${k}: ${k.toLowerCase() === 'host' ? `127.0.0.1:${GW_PORT}` : req.rawHeaders[i + 1]}`)
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n')
    if (head.length) upstream.write(head)
    socket.pipe(upstream).pipe(socket)
  })
  const close = () => { socket.destroy(); upstream.destroy() }
  upstream.on('error', close)
  socket.on('error', close)
  upstream.on('close', close)
  socket.on('close', close)
})

// Longer than clients keep idle connections, so the server never closes one
// just as a client sends on it.
server.keepAliveTimeout = 65_000

server.listen(WEB_PORT, '0.0.0.0', () => {
  console.log(`[sandbox-web] http://localhost:${WEB_PORT}  (API :${API_PORT}, gateway :${GW_PORT}, ui ${DIST})`)
})

const shutdown = () => server.close(() => process.exit(0))
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
