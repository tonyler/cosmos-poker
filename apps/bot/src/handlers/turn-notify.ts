import type { Api } from 'grammy'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import { getTelegramIdForUserId, getUserNotifications } from '../db.js'

export interface TurnNotifyDeps {
  pool: Pool
  pubRedis: Redis
  api: Api
  botUsername: string
  miniappName: string
}

function rateLimitKey(sngId: string, userId: string, handNumber: number): string {
  return `bot:turn:${sngId}:${userId}:${handNumber}`
}

export async function handleTurnNotify(
  deps: TurnNotifyDeps,
  payload: { sngId: string; tableId: string; userId: string; handNumber: number },
): Promise<void> {
  const { sngId, userId, handNumber } = payload

  const tgId = await getTelegramIdForUserId(deps.pool, userId)
  if (!tgId) return

  const notificationsOn = await getUserNotifications(deps.pool, userId)
  if (!notificationsOn) return

  const key = rateLimitKey(sngId, userId, handNumber)
  const set = await deps.pubRedis.set(key, '1', 'EX', 7200, 'NX')
  if (set === null) return

  const url = `https://t.me/${deps.botUsername}/${deps.miniappName}?startapp=${sngId}`
  const text = `Your turn at the poker table! Click to play:\n${url}`

  await deps.api.sendMessage(Number(tgId), text)
}
