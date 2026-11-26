/**
 * Free-table bots. They never write ledger entries and only join tables
 * created with "Add bots" that have a zero buy-in and zero fee, and only once
 * a person is waiting there. They arrive a few seconds apart, play real poker
 * (packages/table/src/bot.ts) at a human pace, and reconnect after a restart.
 */
import crypto from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { WebSocket } from 'ws'
import { initRedis, createSession } from '../packages/auth/src/index.js'
import { chooseBotAction, BOT_STYLES, type BotStyle, type ClientView } from '../packages/table/src/index.js'

const DATABASE_URL = process.env.DATABASE_URL
const REDIS_URL = process.env.REDIS_URL
if (!DATABASE_URL || !REDIS_URL) throw new Error('DATABASE_URL and REDIS_URL are required')

const API_BASE = process.env.BOT_API_BASE ?? 'http://127.0.0.1:3006'
const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4006'
const POLL_MS = 5_000

const NAMES = ['Maya', 'Leo', 'Iris', 'Theo', 'Nora', 'Felix', 'Ada', 'Hugo', 'Zoe', 'Milo', 'Lena', 'Otto']
const STYLE_ORDER = [BOT_STYLES.shark, BOT_STYLES.rock, BOT_STYLES.station, BOT_STYLES.maniac]
// Names say "bot": players should know who they are up against.
const BOTS = NAMES.map((name, i) => ({
  telegramId: -2001 - i,
  name: `${name} bot`,
  username: `${name.toLowerCase()}_bot`,
  style: STYLE_ORDER[i % STYLE_ORDER.length]!,
  userId: '',
}))
type Bot = typeof BOTS[number]

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 5 })
const subscriber = new Redis(REDIS_URL)
initRedis(REDIS_URL)

const joining = new Set<string>()   // bot userIds on their way to a seat
const playing = new Map<string, WebSocket>() // `${botUserId}:${sngId}`

const MEMO_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const memoCode = () => Array.from(crypto.randomBytes(6), b => MEMO_CHARS[b % MEMO_CHARS.length]).join('')
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function ensureBots(): Promise<void> {
  for (const bot of BOTS) {
    const { rows: [row] } = await pool.query<{ id: string }>(
      `INSERT INTO users (telegram_id, first_name, username, memo_code)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (telegram_id) DO UPDATE SET first_name = EXCLUDED.first_name, username = EXCLUDED.username
       RETURNING id`,
      [String(bot.telegramId), bot.name, bot.username, memoCode()],
    )
    bot.userId = row!.id
  }
}

/** Sessions are keyed by our users.id, the same as a person's. */
async function tokenFor(bot: Bot): Promise<string> {
  return (await createSession(bot.userId)).token
}

/** Free opted-in tables where a person waits, with their open seats. */
async function tablesToFill(): Promise<{ id: string; open: number }[]> {
  const { rows } = await pool.query<{ id: string; open: number }>(
    `SELECT s.id, (t.max_players - COUNT(r.id))::int AS open
       FROM sngs s
       JOIN sng_templates t ON t.id = s.template_id
       JOIN sng_registrations r ON r.sng_id = s.id AND r.unregistered_at IS NULL
       JOIN users u ON u.id = r.user_id
      WHERE s.status = 'registering' AND s.allow_bots = true
        AND t.buyin_uatom = 0 AND t.fee_uatom = 0
      GROUP BY s.id, t.max_players
     HAVING COUNT(*) FILTER (WHERE u.telegram_id IS NULL OR u.telegram_id > 0) > 0
        AND COUNT(r.id) < t.max_players`,
  )
  return rows
}

/** Bots not seated in any game that is still on. */
async function idleBots(): Promise<Bot[]> {
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT r.user_id FROM sng_registrations r JOIN sngs s ON s.id = r.sng_id
      WHERE r.unregistered_at IS NULL AND s.status IN ('registering', 'starting', 'running')
        AND r.user_id = ANY($1)`,
    [BOTS.map(b => b.userId)],
  )
  const busy = new Set(rows.map(r => r.user_id))
  return BOTS.filter(b => !busy.has(b.userId) && !joining.has(b.userId)).sort(() => Math.random() - 0.5)
}

async function fillTable(sngId: string, open: number): Promise<void> {
  const bots = (await idleBots()).slice(0, open)
  for (const bot of bots) joining.add(bot.userId)
  try {
    for (const bot of bots) {
      // People drift in: a few seconds between arrivals.
      await pause(1_500 + Math.random() * 3_000)
      const token = await tokenFor(bot)
      const res = await fetch(`${API_BASE}/api/sngs/${sngId}/register`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        // 409 = the table filled or started meanwhile; anything else is a bug worth seeing.
        if (res.status === 409) break
        console.error('[free-bots] join failed', { sngId, bot: bot.username, status: res.status, body: body.slice(0, 200) })
        continue
      }
      console.log('[free-bots] joined', { sngId, bot: bot.username })
      play(bot, sngId, token)
    }
  } finally {
    for (const bot of bots) joining.delete(bot.userId)
  }
}

function play(bot: Bot, sngId: string, token: string, attempt = 0): void {
  const key = `${bot.userId}:${sngId}`
  if (playing.has(key) && attempt === 0) return
  const ws = new WebSocket(WS_URL)
  playing.set(key, ws)
  let finished = false
  let pending: NodeJS.Timeout | undefined
  ws.on('open', () => { attempt = 0; ws.send(JSON.stringify({ type: 'auth', token })) })
  ws.on('message', raw => {
    let message: { type: string; tableId?: string; seq?: number; view?: ClientView }
    try { message = JSON.parse(raw.toString()) } catch { return }
    if (message.type === 'finished' && (!message.tableId || message.tableId === sngId)) {
      finished = true
      return ws.close()
    }
    if (message.type !== 'state' || message.tableId !== sngId || !message.view) return
    if (message.view.status === 'finished') { finished = true; return ws.close() }
    // Every new state replaces what the bot was about to do.
    clearTimeout(pending)
    const decision = chooseBotAction(message.view, bot.style as BotStyle, Math.random)
    if (!decision) return
    pending = setTimeout(() => {
      if (ws.readyState !== ws.OPEN) return
      ws.send(JSON.stringify({ type: 'action', tableId: sngId, action: decision.action, amount: decision.amount, seq: message.seq }))
    }, decision.thinkMs)
  })
  ws.on('error', () => ws.close())
  ws.on('close', () => {
    clearTimeout(pending)
    if (playing.get(key) === ws) playing.delete(key)
    if (finished) return
    // The gateway restarted or the link dropped: come back like the app does.
    setTimeout(() => { void stillSeated(bot, sngId).then(seated => { if (seated) play(bot, sngId, token, attempt + 1) }) },
      Math.min(30_000, 1_000 * 2 ** attempt))
  })
}

async function stillSeated(bot: Bot, sngId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM sng_registrations r JOIN sngs s ON s.id = r.sng_id
      WHERE r.sng_id = $1 AND r.user_id = $2 AND r.unregistered_at IS NULL
        AND s.status IN ('registering', 'starting', 'running')`,
    [sngId, bot.userId],
  )
  return rowCount === 1
}

/** After a restart, sit back down at every game a bot is still in. */
async function resume(): Promise<void> {
  const { rows } = await pool.query<{ sng_id: string; user_id: string }>(
    `SELECT r.sng_id, r.user_id FROM sng_registrations r JOIN sngs s ON s.id = r.sng_id
      WHERE r.unregistered_at IS NULL AND s.status IN ('registering', 'starting', 'running')
        AND r.user_id = ANY($1)`,
    [BOTS.map(b => b.userId)],
  )
  for (const row of rows) {
    const bot = BOTS.find(b => b.userId === row.user_id)!
    if (!playing.has(`${bot.userId}:${row.sng_id}`)) play(bot, row.sng_id, await tokenFor(bot))
  }
}

const filling = new Set<string>()
async function scan(): Promise<void> {
  for (const table of await tablesToFill()) {
    if (filling.has(table.id)) continue
    filling.add(table.id)
    void fillTable(table.id, table.open)
      .catch(err => console.error('[free-bots] fill failed', { sngId: table.id, err: String(err) }))
      .finally(() => filling.delete(table.id))
  }
}

await ensureBots()
await resume()
await subscriber.subscribe('poker:free-bots:fill')
subscriber.on('message', () => { void scan().catch(() => {}) })
setInterval(() => { void scan().catch(err => console.error('[free-bots] scan failed', String(err))) }, POLL_MS)
await scan()
console.log(`[free-bots] ready: ${BOTS.length} bots for free tables with "Add bots"`)
