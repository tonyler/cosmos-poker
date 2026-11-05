import type { Context } from 'grammy'
import type { Pool } from 'pg'
import * as ledger from '@poker/ledger'
import * as sng from '@poker/sng'
import { getUserSelfExclusion, setUserSelfExclusion } from '../db.js'

const DURATIONS: Record<string, number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  'permanent': 180,
}

export async function handleSelfExclude(ctx: Context, pool: Pool): Promise<void> {
  const tgId = BigInt(ctx.from!.id)
  const text = ctx.message?.text ?? ''
  const parts = text.trim().split(/\s+/)
  const arg = parts[1]

  if (!arg || !(arg in DURATIONS)) {
    await ctx.reply(
      'Usage: /selfexclude <duration>\n\n' +
      'Options: 1d, 7d, 30d, permanent (180 days)\n\n' +
      '⚠️ Self-exclusion is irrevocable until it expires.',
    )
    return
  }

  let user = await ledger.getUserByTelegramId(tgId)
  if (!user) user = await ledger.createUser(tgId)

  const existing = await getUserSelfExclusion(pool, user.id)
  if (existing && existing > new Date()) {
    await ctx.reply(
      `You are already self-excluded until ${existing.toUTCString()}. ` +
      `This cannot be reversed early.`,
    )
    return
  }

  const days = DURATIONS[arg]!
  const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  await setUserSelfExclusion(pool, user.id, until)
  // Leave anything not yet started, so nothing deals them in later.
  await sng.unregisterAll(pool, user.id)

  await ctx.reply(
    `Self-exclusion applied until ${until.toUTCString()}.\n\n` +
    `You have left any game that hadn't started, and you will not be able to join games during this period. ` +
    `This cannot be reversed early.`,
  )
}
