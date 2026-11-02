import { describe, it, expect, beforeAll, beforeEach, inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { handleTurnNotify } from '../src/handlers/turn-notify.js'
import { setUserNotifications } from '../src/db.js'

pg.types.setTypeParser(20, BigInt)

describe('turn notifications', () => {
  let pool: pg.Pool
  let userId: string
  let tgId: bigint

  const redisMock = (() => {
    const store = new Map<string, string>()
    return {
      set: async (key: string, _val: string, _mode: string, _ttl: number, flag: string) => {
        if (flag === 'NX' && store.has(key)) return null
        store.set(key, '1')
        return 'OK'
      },
      clear: () => store.clear(),
    }
  })()

  beforeAll(async () => {
    const databaseUrl = inject('botDbUrl')
    pool = new pg.Pool({ connectionString: databaseUrl })
    ledger.init({ connectionString: databaseUrl })
  })

  beforeEach(async () => {
    tgId = BigInt(Math.floor(Math.random() * 1e12))
    const user = await ledger.createUser(tgId)
    userId = user.id
    await setUserNotifications(pool, userId, true)
    redisMock.clear()
  })

  it('sends DM when notifications enabled and not yet notified', async () => {
    const dmsSent: { chatId: number; text: string }[] = []
    const mockApi = {
      sendMessage: async (chatId: number, text: string) => {
        dmsSent.push({ chatId, text })
      },
    }

    await handleTurnNotify(
      { pool, pubRedis: redisMock as any, api: mockApi as any, botUsername: 'TestBot', miniappName: 'poker' },
      { sngId: 'sng1', tableId: 'table1', userId, handNumber: 1 },
    )
    expect(dmsSent.length).toBe(1)
    expect(dmsSent[0]!.chatId).toBe(Number(tgId))
    expect(dmsSent[0]!.text).toMatch(/your turn|poker/i)
  })

  it('does not send DM when notifications disabled', async () => {
    await setUserNotifications(pool, userId, false)
    const dmsSent: unknown[] = []
    const mockApi = { sendMessage: async (...args: unknown[]) => { dmsSent.push(args) } }

    await handleTurnNotify(
      { pool, pubRedis: redisMock as any, api: mockApi as any, botUsername: 'TestBot', miniappName: 'poker' },
      { sngId: 'sng1', tableId: 'table1', userId, handNumber: 1 },
    )
    expect(dmsSent.length).toBe(0)
  })

  it('sends at most once per hand (rate limited)', async () => {
    const dmsSent: { chatId: number; text: string }[] = []
    const mockApi = {
      sendMessage: async (chatId: number, text: string) => {
        dmsSent.push({ chatId, text })
      },
    }

    const payload = { sngId: 'sng2', tableId: 'table2', userId, handNumber: 5 }
    await handleTurnNotify(
      { pool, pubRedis: redisMock as any, api: mockApi as any, botUsername: 'TestBot', miniappName: 'poker' },
      payload,
    )
    await handleTurnNotify(
      { pool, pubRedis: redisMock as any, api: mockApi as any, botUsername: 'TestBot', miniappName: 'poker' },
      payload,
    )

    expect(dmsSent.length).toBe(1)
  })
})
