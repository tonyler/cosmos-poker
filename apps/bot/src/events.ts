import type { Redis } from 'ioredis'
import type { Api } from 'grammy'
import type { Pool } from 'pg'
import { handleSeatFilled, handleStarted, handleFinished } from './handlers/announcements.js'
import { handleTurnNotify } from './handlers/turn-notify.js'
import { handleTournamentTable } from './handlers/tournament-table.js'
import type { TelegramQueue } from './queue.js'

export interface EventHandlerDeps {
  pool: Pool
  pubRedis: Redis
  api: Api
  queue: TelegramQueue
  chatId: bigint
  botUsername: string
  miniappName: string
}

export function startEventListener(subRedis: Redis, deps: EventHandlerDeps): void {
  subRedis.subscribe(
    'poker:sng:seat_filled',
    'poker:sng:started',
    'poker:sng:finished',
    'poker:turn:notify',
    (err) => {
      if (err) console.error('[events] subscribe error:', err)
    },
  )

  subRedis.on('message', (channel: string, message: string) => {
    void dispatch(channel, message, deps).catch((err) => {
      console.error('[events] dispatch error:', { channel, err })
    })
  })
}

async function dispatch(
  channel: string,
  message: string,
  deps: EventHandlerDeps,
): Promise<void> {
  const payload = JSON.parse(message) as Record<string, unknown>

  const annDeps = {
    pool: deps.pool,
    api: deps.api,
    queue: deps.queue,
    chatId: deps.chatId,
    botUsername: deps.botUsername,
    miniappName: deps.miniappName,
  }

  if (channel === 'poker:sng:seat_filled') {
    await handleSeatFilled(annDeps, payload['sngId'] as string)
  } else if (channel === 'poker:sng:started') {
    if (await handleTournamentTable(annDeps, payload['sngId'] as string)) return
    await handleStarted(annDeps, payload['sngId'] as string)
  } else if (channel === 'poker:sng:finished') {
    await handleFinished(
      annDeps,
      payload['sngId'] as string,
      payload['placements'] as { userId: string; place: number }[],
    )
  } else if (channel === 'poker:turn:notify') {
    await handleTurnNotify(
      {
        pool: deps.pool,
        pubRedis: deps.pubRedis,
        api: deps.api,
        botUsername: deps.botUsername,
        miniappName: deps.miniappName,
      },
      payload as { sngId: string; tableId: string; userId: string; handNumber: number },
    )
  }
}
