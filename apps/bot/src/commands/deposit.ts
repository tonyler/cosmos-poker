import type { Context } from 'grammy'
import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'

async function getOrCreateUser(tgId: bigint) {
  const existing = await ledger.getUserByTelegramId(tgId)
  if (existing) return existing
  return ledger.createUser(tgId)
}

function depositMessage(depositAddress: string, memoCode: string): string {
  return (
    `To deposit, send ATOM to:\n\n` +
    `<code>${depositAddress}</code>\n\n` +
    `With memo:\n<code>${memoCode}</code>\n\n` +
    `⚠️ The memo is required — funds without it cannot be credited.`
  )
}

export async function handleDeposit(
  ctx: Context,
  pool: Pool,
  depositAddress: string,
): Promise<void> {
  const tgId = BigInt(ctx.from!.id)
  const isGroup = ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup'

  if (isGroup) {
    await ctx.reply('This command is DM only.')
    const user = await getOrCreateUser(tgId)
    await ctx.api.sendMessage(
      ctx.from!.id,
      depositMessage(depositAddress, user.memo_code),
      { parse_mode: 'HTML' },
    )
    return
  }

  const user = await getOrCreateUser(tgId)
  await ctx.reply(depositMessage(depositAddress, user.memo_code), { parse_mode: 'HTML' })
}
