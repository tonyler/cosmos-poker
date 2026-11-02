import type { Context } from 'grammy'
import type { Pool } from 'pg'
import * as sng from '@poker/sng'

export async function handleSngs(
  ctx: Context,
  pool: Pool,
  botUsername: string,
  miniappName: string,
): Promise<void> {
  const openSngs = await sng.listOpenSngs(pool)

  if (openSngs.length === 0) {
    await ctx.reply('No open tournaments right now. Check back soon!')
    return
  }

  const lines = openSngs.map((detail) => {
    const { template, registrant_count } = detail
    const buyin = (Number(template.buyin_uatom) / 1_000_000).toFixed(2)
    return `• ${template.name} — ${buyin} ATOM — ${registrant_count}/${template.max_players} players`
  })

  const keyboard = openSngs.map((detail) => [
    {
      text: `Join ${detail.template.name}`,
      url: `https://t.me/${botUsername}/${miniappName}?startapp=${detail.id}`,
    },
  ])

  await ctx.reply(`Open tournaments:\n\n${lines.join('\n')}`, {
    reply_markup: { inline_keyboard: keyboard },
  })
}
