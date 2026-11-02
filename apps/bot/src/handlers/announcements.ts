import type { Api } from 'grammy'
import type { Pool } from 'pg'
import type { SngDetail } from '@poker/sng'
import * as sng from '@poker/sng'
import { getAnnouncement, saveAnnouncement, getTelegramIdForUserId } from '../db.js'
import type { TelegramQueue } from '../queue.js'

export interface AnnouncementDeps {
  pool: Pool
  api: Api
  queue: TelegramQueue
  chatId: bigint
  botUsername: string
  miniappName: string
}

function deepLink(botUsername: string, miniappName: string, sngId: string): string {
  return `https://t.me/${botUsername}/${miniappName}?startapp=${sngId}`
}

function uatomToAtom(uatom: bigint): string {
  return (Number(uatom) / 1_000_000).toFixed(2)
}

function announcementText(detail: SngDetail, registered: number): string {
  const { template } = detail
  const buyin = uatomToAtom(template.buyin_uatom)
  const fee = uatomToAtom(template.fee_uatom)
  return (
    `🃏 <b>${template.name}</b>\n` +
    `Buy-in: ${buyin} ATOM + ${fee} ATOM fee\n` +
    `Players: ${registered}/${template.max_players}\n` +
    `Status: Registering`
  )
}

export async function postAnnouncement(deps: AnnouncementDeps, sngId: string): Promise<void> {
  const detail = await sng.getSng(deps.pool, sngId)
  if (!detail) {
    console.warn('[announcements] postAnnouncement: SNG not found', sngId)
    return
  }

  const registered = detail.registrations.filter((r) => r.unregistered_at == null).length
  const text = announcementText(detail, registered)
  const url = deepLink(deps.botUsername, deps.miniappName, sngId)

  const msg = await deps.queue.enqueue(() =>
    deps.api.sendMessage(String(deps.chatId), text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '🎮 Join Game', url }]],
      },
    }),
  )

  await saveAnnouncement(deps.pool, sngId, deps.chatId, BigInt(msg.message_id))
}

export async function handleSeatFilled(deps: AnnouncementDeps, sngId: string): Promise<void> {
  const ann = await getAnnouncement(deps.pool, sngId)
  if (!ann) {
    console.warn('[announcements] handleSeatFilled: no announcement found for', sngId)
    return
  }

  const detail = await sng.getSng(deps.pool, sngId)
  if (!detail) return

  const registered = detail.registrations.filter((r) => r.unregistered_at == null).length
  const text = announcementText(detail, registered)
  const url = deepLink(deps.botUsername, deps.miniappName, sngId)

  await deps.queue.enqueue(() =>
    deps.api.editMessageText(String(ann.chat_id), Number(ann.message_id), text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '🎮 Join Game', url }]],
      },
    }),
  )
}

export async function handleStarted(deps: AnnouncementDeps, sngId: string): Promise<void> {
  const ann = await getAnnouncement(deps.pool, sngId)
  if (!ann) {
    console.warn('[announcements] handleStarted: no announcement found for', sngId)
    return
  }

  const detail = await sng.getSng(deps.pool, sngId)
  if (!detail) return

  const { template } = detail
  const text =
    `🃏 <b>${template.name}</b>\n` +
    `Buy-in: ${uatomToAtom(template.buyin_uatom)} ATOM\n` +
    `Status: <b>Game in progress</b>`

  await deps.queue.enqueue(() =>
    deps.api.editMessageText(String(ann.chat_id), Number(ann.message_id), text, {
      parse_mode: 'HTML',
    }),
  )
}

export async function handleFinished(
  deps: AnnouncementDeps,
  sngId: string,
  placements: { userId: string; place: number }[],
): Promise<void> {
  const sorted = [...placements].sort((a, b) => a.place - b.place)

  const lines: string[] = ['🏆 <b>Game Finished!</b>']
  for (const p of sorted.slice(0, 3)) {
    const tgId = await getTelegramIdForUserId(deps.pool, p.userId)
    const label = tgId ? `<a href="tg://user?id=${tgId}">Player</a>` : `Player`
    const medal = p.place === 1 ? '🥇' : p.place === 2 ? '🥈' : '🥉'
    lines.push(`${medal} ${label}`)
  }

  const text = lines.join('\n')

  await deps.queue.enqueue(() =>
    deps.api.sendMessage(String(deps.chatId), text, { parse_mode: 'HTML' }),
  )
}
