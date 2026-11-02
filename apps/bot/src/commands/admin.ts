import type { Context } from 'grammy'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import * as sng from '@poker/sng'
import type { AnnouncementDeps } from '../handlers/announcements.js'
import { postAnnouncement } from '../handlers/announcements.js'

export async function requireAdmin(ctx: Context, adminTelegramId: bigint): Promise<boolean> {
  const id = BigInt(ctx.from?.id ?? 0)
  if (id === adminTelegramId && id !== 0n) return true
  await ctx.reply('Not authorized. Admin only.')
  return false
}

export async function handleAdminOpen(
  ctx: Context,
  pool: Pool,
  deps: AnnouncementDeps,
): Promise<void> {
  const text = ctx.message?.text ?? ''
  const parts = text.trim().split(/\s+/)
  const templateId = parts[1]

  if (!templateId) {
    await ctx.reply('Usage: /open <templateId>')
    return
  }

  try {
    const created = await sng.createSng(pool, templateId)
    await postAnnouncement(deps, created.id)
    await ctx.reply(`SNG created: ${created.id}`)
  } catch (err) {
    await ctx.reply(`Failed to create SNG: ${(err as Error).message}`)
  }
}

export async function handleAdminCancel(ctx: Context, pool: Pool): Promise<void> {
  const text = ctx.message?.text ?? ''
  const parts = text.trim().split(/\s+/)
  const sngId = parts[1]

  if (!sngId) {
    await ctx.reply('Usage: /cancel <sngId>')
    return
  }

  try {
    await sng.cancelSng(pool, sngId, 'Admin cancelled', true)
    await ctx.reply(`SNG ${sngId} cancelled.`)
  } catch (err) {
    await ctx.reply(`Failed to cancel: ${(err as Error).message}`)
  }
}

export async function handleAdminStatus(ctx: Context, pool: Pool, redis: Redis): Promise<void> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::int AS count FROM sngs WHERE status = 'needs_review'`,
  )
  const needsReview = rows[0]?.count ?? '0'

  await ctx.reply(
    `<b>System status</b>\n\n` +
    `SNGs needs_review: ${needsReview}`,
    { parse_mode: 'HTML' },
  )
}
