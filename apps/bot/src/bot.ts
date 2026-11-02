import { Bot } from 'grammy'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import type { Config } from './config.js'
import { TelegramQueue } from './queue.js'
import { handleStart } from './commands/start.js'
import { handleBalance } from './commands/balance.js'
import { handleDeposit } from './commands/deposit.js'
import { handleHelp } from './commands/help.js'
import { handleSngs } from './commands/sngs.js'
import { handleNotifications } from './commands/notifications.js'
import { handleSelfExclude } from './commands/selfexclude.js'
import { handleLimits } from './commands/limits.js'
import { requireAdmin, handleAdminOpen, handleAdminCancel, handleAdminStatus } from './commands/admin.js'

export function createBot(config: Config, pool: Pool, pubRedis: Redis): Bot {
  const bot = new Bot(config.BOT_TOKEN)
  const queue = new TelegramQueue()

  const annDeps = {
    pool,
    api: bot.api,
    queue,
    chatId: config.ANNOUNCEMENT_CHAT_ID,
    botUsername: config.BOT_USERNAME,
    miniappName: config.MINIAPP_NAME,
  }

  bot.command('start', (ctx) => handleStart(ctx, config.BOT_USERNAME, config.MINIAPP_NAME))
  bot.command('balance', (ctx) => handleBalance(ctx, pool))
  bot.command('deposit', (ctx) => handleDeposit(ctx, pool, config.DEPOSIT_ADDRESS))
  bot.command('help', (ctx) => handleHelp(ctx))
  bot.command('sngs', (ctx) => handleSngs(ctx, pool, config.BOT_USERNAME, config.MINIAPP_NAME))
  bot.command('notifications', (ctx) => handleNotifications(ctx, pool))
  bot.command('selfexclude', (ctx) => handleSelfExclude(ctx, pool))
  bot.command('limits', (ctx) => handleLimits(ctx, pool))

  bot.command('open', async (ctx) => {
    if (!(await requireAdmin(ctx, config.ADMIN_TELEGRAM_ID))) return
    await handleAdminOpen(ctx, pool, annDeps)
  })

  bot.command('cancel', async (ctx) => {
    if (!(await requireAdmin(ctx, config.ADMIN_TELEGRAM_ID))) return
    await handleAdminCancel(ctx, pool)
  })

  bot.command('status', async (ctx) => {
    if (!(await requireAdmin(ctx, config.ADMIN_TELEGRAM_ID))) return
    await handleAdminStatus(ctx, pool, pubRedis)
  })

  bot.catch((err) => {
    console.error('[bot] Unhandled error:', err)
  })

  return bot
}
