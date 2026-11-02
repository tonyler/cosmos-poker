import pg from 'pg'
import { Redis } from 'ioredis'
import * as ledger from '@poker/ledger'
import { loadConfig } from './config.js'
import { createBot } from './bot.js'
import { startEventListener } from './events.js'
import { TelegramQueue } from './queue.js'

pg.types.setTypeParser(20, BigInt)

const config = loadConfig()

const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 })
ledger.init({ connectionString: config.DATABASE_URL, max: 5 })

// Two Redis clients: one for pub (commands/events), one for sub (blocked in subscribe mode)
const pubRedis = new Redis(config.REDIS_URL)
const subRedis = new Redis(config.REDIS_URL)

const bot = createBot(config, pool, pubRedis)

const queue = new TelegramQueue()

startEventListener(subRedis, {
  pool,
  pubRedis,
  api: bot.api,
  queue,
  chatId: config.ANNOUNCEMENT_CHAT_ID,
  botUsername: config.BOT_USERNAME,
  miniappName: config.MINIAPP_NAME,
})

// Long polling — for webhooks, replace with bot.api.setWebhook(url)
// and handle updates via HTTP server (e.g. Fastify + bot.handleUpdate)
bot.start({
  onStart: (info) => {
    console.info(`[bot] Started as @${info.username}`)
  },
})

async function shutdown(): Promise<void> {
  console.info('[bot] Shutting down...')
  await bot.stop()
  subRedis.disconnect()
  pubRedis.disconnect()
  await pool.end()
  await ledger.close()
}

process.once('SIGTERM', () => void shutdown())
process.once('SIGINT', () => void shutdown())
