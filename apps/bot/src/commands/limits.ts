import type { Context } from 'grammy'
import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { getUserSelfExclusion, getUserNotifications } from '../db.js'

export async function handleLimits(ctx: Context, pool: Pool): Promise<void> {
  const tgId = BigInt(ctx.from!.id)

  let user = await ledger.getUserByTelegramId(tgId)
  if (!user) user = await ledger.createUser(tgId)

  const exclusion = await getUserSelfExclusion(pool, user.id)
  const notifications = await getUserNotifications(pool, user.id)
  const balance = await ledger.getBalance(user.id)

  const exclusionLine =
    exclusion && exclusion > new Date()
      ? `⛔ Self-excluded until: ${exclusion.toUTCString()}`
      : `✅ Not self-excluded`

  await ctx.reply(
    `<b>Your account status</b>\n\n` +
    `Balance: ${(Number(balance) / 1_000_000).toFixed(6)} ATOM\n` +
    `Turn notifications: ${notifications ? 'on' : 'off'}\n` +
    `${exclusionLine}`,
    { parse_mode: 'HTML' },
  )
}
