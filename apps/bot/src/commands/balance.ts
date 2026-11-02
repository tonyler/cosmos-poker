import type { Context } from 'grammy'
import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'

function uatomToAtom(uatom: bigint): string {
  return (Number(uatom) / 1_000_000).toFixed(6)
}

async function getOrCreateUser(tgId: bigint) {
  const existing = await ledger.getUserByTelegramId(tgId)
  if (existing) return existing
  return ledger.createUser(tgId)
}

export async function handleBalance(ctx: Context, pool: Pool): Promise<void> {
  const tgId = BigInt(ctx.from!.id)
  const isGroup = ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup'

  if (isGroup) {
    await ctx.reply('This command is DM only.')
    const user = await getOrCreateUser(tgId)
    const balance = await ledger.getBalance(user.id)
    await ctx.api.sendMessage(
      ctx.from!.id,
      `Your balance: ${uatomToAtom(balance)} ATOM (${balance} uatom)`,
    )
    return
  }

  const user = await getOrCreateUser(tgId)
  const balance = await ledger.getBalance(user.id)
  await ctx.reply(`Your balance: ${uatomToAtom(balance)} ATOM (${balance} uatom)`)
}
