import type { Api } from 'grammy'
import type { Pool } from 'pg'
import * as sng from '@poker/sng'
import { getTelegramIdForUserId, getUserNotifications } from '../db.js'
import type { TelegramQueue } from '../queue.js'

export interface TournamentTableDeps {
  pool: Pool
  api: Api
  queue: TelegramQueue
  botUsername: string
  miniappName: string
}

/** Tell each player when their tournament table is dealt: at the start and
 * for every next round. Returns false when the game isn't a tournament table. */
export async function handleTournamentTable(deps: TournamentTableDeps, tableId: string): Promise<boolean> {
  const table = await sng.getSng(deps.pool, tableId)
  if (!table?.parent_id) return false
  const url = `https://t.me/${deps.botUsername}/${deps.miniappName}?startapp=${table.parent_id}`
  const text = table.round === 1
    ? `Your tournament has started. Your table is ready:\n${url}`
    : `You're through to the next round. Your table is ready:\n${url}`
  for (const reg of table.registrations) {
    if (reg.unregistered_at) continue
    if (!(await getUserNotifications(deps.pool, reg.user_id))) continue
    const tgId = await getTelegramIdForUserId(deps.pool, reg.user_id)
    if (!tgId) continue
    await deps.queue.enqueue(() => deps.api.sendMessage(Number(tgId), text))
      .catch((err) => console.warn('[tournament-table] message failed', { tableId, err: String(err) }))
  }
  return true
}
