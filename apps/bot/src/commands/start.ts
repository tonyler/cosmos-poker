import type { Context } from 'grammy'
import * as ledger from '@poker/ledger'

export async function handleStart(
  ctx: Context,
  botUsername: string,
  miniappName: string,
): Promise<void> {
  const tgId = BigInt(ctx.from!.id)

  const existing = await ledger.getUserByTelegramId(tgId)
  if (!existing) {
    await ledger.createUser(tgId)
  }

  const appUrl = `https://t.me/${botUsername}/${miniappName}`

  await ctx.reply(
    `Welcome to Poker! 🃏\n\n` +
    `Play provably-fair poker on-chain.\n\n` +
    `Use /balance to check your balance.\n` +
    `Use /deposit to add funds.\n` +
    `Use /help to learn more.\n\n` +
    `Open the app: ${appUrl}`,
  )
}
