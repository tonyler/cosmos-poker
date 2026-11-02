import type { Context } from 'grammy'
import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import { getUserNotifications, setUserNotifications } from '../db.js'

export async function handleNotifications(ctx: Context, pool: Pool): Promise<void> {
  const tgId = BigInt(ctx.from!.id)

  let user = await ledger.getUserByTelegramId(tgId)
  if (!user) user = await ledger.createUser(tgId)

  const current = await getUserNotifications(pool, user.id)
  const next = !current
  await setUserNotifications(pool, user.id, next)

  await ctx.reply(
    next
      ? 'Turn notifications enabled. You will receive a DM when it is your turn.'
      : 'Turn notifications disabled.',
  )
}
