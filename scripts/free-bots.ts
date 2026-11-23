/**
 * Free-table bot filler. It never writes ledger entries and only registers at
 * tables explicitly marked allow_bots with a zero buy-in and zero fee.
 */
import crypto from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { WebSocket } from 'ws'

const DATABASE_URL = process.env.DATABASE_URL
const REDIS_URL = process.env.REDIS_URL
if (!DATABASE_URL || !REDIS_URL) throw new Error('DATABASE_URL and REDIS_URL are required')

const API_BASE = process.env.BOT_API_BASE ?? 'http://127.0.0.1:3006'
const WS_URL = process.env.BOT_WS_URL ?? 'ws://127.0.0.1:4006'
const FILL_DELAY_MS = 1_000
const POLL_MS = 10_000

const BOTS = [
  { telegramId: -2001, name: 'Alpha', username: 'bot_alpha' },
  { telegramId: -2002, name: 'Bravo', username: 'bot_bravo' },
  { telegramId: -2003, name: 'Charlie', username: 'bot_charlie' },
  { telegramId: -2004, name: 'Delta', username: 'bot_delta' },
  { telegramId: -2005, name: 'Echo', username: 'bot_echo' },
  { telegramId: -2006, name: 'Foxtrot', username: 'bot_foxtrot' },
  { telegramId: -2007, name: 'Golf', username: 'bot_golf' },
  { telegramId: -2008, name: 'Hotel', username: 'bot_hotel' },
]

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 5 })
const redis = new Redis(REDIS_URL)
const subscriber = new Redis(REDIS_URL)
const scheduled = new Set<string>()
/** Bot user ids, by telegram id. */
const botUserIds = new Map<number, string>()

const MEMO_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function memoCode() {
  return Array.from(crypto.randomBytes(6), b => MEMO_CHARS[b % MEMO_CHARS.length]).join('')
}

/** A fresh session for a bot, in the same shape the API's own sessions use. */
async function sessionToken(userId: string): Promise<string> {
  // A fresh token avoids a bot becoming permanently unable to rejoin after a
  // quiet 24-hour period expires its prior session.
  const token = crypto.randomBytes(32).toString('base64url')
  const hash = crypto.createHash('sha256').update(Buffer.from(token, 'base64url')).digest('hex')
  const ttl = 24 * 60 * 60
  await redis.pipeline()
    .set(`session:${hash}`, `${userId}:${ttl}`, 'EX', ttl)
    .sadd(`user:${userId}:sessions`, hash)
    .expire(`user:${userId}:sessions`, ttl)
    .exec()
  return token
}

async function ensureBots(): Promise<void> {
  for (const bot of BOTS) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (telegram_id, first_name, username, memo_code)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (telegram_id) DO UPDATE SET first_name = EXCLUDED.first_name, username = EXCLUDED.username
       RETURNING id`,
      [String(bot.telegramId), bot.name, bot.username, memoCode()],
    )
    botUserIds.set(bot.telegramId, rows[0]!.id)
  }
}

async function fillTable(sngId: string): Promise<void> {
  if (scheduled.has(sngId)) return
  scheduled.add(sngId)
  try {
    const { rows } = await pool.query<{ max_players: number; registered: number }>(
      `SELECT t.max_players, COUNT(r.id) FILTER (WHERE r.unregistered_at IS NULL)::int AS registered
       FROM sngs s
       JOIN sng_templates t ON t.id = s.template_id
       LEFT JOIN sng_registrations r ON r.sng_id = s.id
       WHERE s.id = $1 AND s.status = 'registering' AND s.allow_bots = true
         AND t.buyin_uatom = 0 AND t.fee_uatom = 0
       GROUP BY t.max_players`,
      [sngId],
    )
    const table = rows[0]
    if (!table) return
    // Try every bot in turn until the seats are filled: some may be busy at
    // another table.
    let missing = Math.max(0, table.max_players - table.registered)
    for (const bot of BOTS) {
      if (missing === 0) break
      await new Promise((resolve) => setTimeout(resolve, FILL_DELAY_MS))
      if (await joinAndPlay(sngId, bot)) missing -= 1
    }
  } finally {
    scheduled.delete(sngId)
  }
}

/** Registers a bot and plays its game. False if it couldn't take the seat. */
async function joinAndPlay(sngId: string, bot: typeof BOTS[number]): Promise<boolean> {
  const token = await sessionToken(botUserIds.get(bot.telegramId)!)
  try {
    const response = await fetch(`${API_BASE}/api/sngs/${sngId}/register`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
    })
    if (!response.ok) return false // filled, cancelled, or this bot is already in another game
    play(sngId, token)
    return true
  } catch (err) {
    console.error('[free-bots] register failed', { sngId, bot: bot.username, err: String(err) })
    return false
  }
}

function play(sngId: string, token: string): void {
  const ws = new WebSocket(WS_URL)
  let latestSeq = -1
  ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })))
  ws.on('message', raw => {
    try {
      const message = JSON.parse(raw.toString())
      if (message.type === 'finished') return ws.close()
      if (message.type !== 'state' || message.tableId !== sngId || message.seq === latestSeq) return
      latestSeq = message.seq
      const view = message.view
      if (view.actingUserId !== view.myUserId) return
      const legal = view.legalActions as { action: string }[]
      const action = legal.find(a => a.action === 'check') ?? legal.find(a => a.action === 'call') ?? legal.find(a => a.action === 'fold')
      if (!action) return
      setTimeout(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'action', tableId: sngId, action: action.action, seq: message.seq }))
      }, 300 + Math.floor(Math.random() * 400))
    } catch { /* malformed gateway message: wait for the next state */ }
  })
  ws.on('error', () => ws.close())
}

async function scan(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT s.id FROM sngs s JOIN sng_templates t ON t.id = s.template_id
     WHERE s.status = 'registering' AND s.allow_bots = true AND t.buyin_uatom = 0 AND t.fee_uatom = 0`,
  )
  for (const row of rows) void fillTable(row.id)
}

await ensureBots()
await subscriber.subscribe('poker:free-bots:fill')
subscriber.on('message', (_channel, raw) => {
  try { const { sngId } = JSON.parse(raw) as { sngId?: string }; if (sngId) void fillTable(sngId) } catch { /* ignored */ }
})
setInterval(() => void scan(), POLL_MS)
await scan()
console.log('[free-bots] ready; filling opted-in free tables only')
