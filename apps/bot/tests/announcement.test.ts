import { describe, it, expect, beforeAll, inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { saveAnnouncement, getAnnouncement } from '../src/db.js'
import { handleSeatFilled } from '../src/handlers/announcements.js'
import * as sng from '@poker/sng'

pg.types.setTypeParser(20, BigInt)

describe('announcements', () => {
  let pool: pg.Pool
  let sngId: string

  beforeAll(async () => {
    const databaseUrl = inject('botDbUrl')
    pool = new pg.Pool({ connectionString: databaseUrl })
    ledger.init({ connectionString: databaseUrl })

    const template = await sng.createTemplate(pool, {
      name: 'Test SNG',
      buyin_uatom: 1_000_000n,
      fee_uatom: 50_000n,
      max_players: 2,
      starting_chips: 1000,
      blind_structure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 300_000 }],
      payout_structure: [{ place: 1, pctBps: 10000 }],
    })
    const created = await sng.createSng(pool, template.id)
    sngId = created.id
  })

  it('saveAnnouncement persists and getAnnouncement retrieves', async () => {
    await saveAnnouncement(pool, sngId, -1001234567890n, 99999n)
    const ann = await getAnnouncement(pool, sngId)
    expect(ann).not.toBeNull()
    expect(ann!.message_id).toBe(99999n)
    expect(ann!.chat_id).toBe(-1001234567890n)
  })

  it('handleSeatFilled edits stored message (not sends new)', async () => {
    const editCalls: unknown[][] = []
    const mockApi = {
      editMessageText: async (...args: unknown[]) => {
        editCalls.push(args)
        return {}
      },
      sendMessage: async () => {
        throw new Error('should not send new message')
      },
    }

    await saveAnnouncement(pool, sngId, -1001234567890n, 88888n)

    await handleSeatFilled(
      {
        pool,
        api: mockApi as any,
        queue: { enqueue: (fn: () => Promise<unknown>) => fn() } as any,
        chatId: -1001234567890n,
        botUsername: 'TestBot',
        miniappName: 'poker',
      },
      sngId,
    )
    expect(editCalls.length).toBe(1)
    expect(editCalls[0]![1]).toBe(88888)
  })

  it('after fresh handler instance, edits correct message_id from DB', async () => {
    const editCalls: unknown[][] = []
    const mockApi2 = {
      editMessageText: async (...args: unknown[]) => {
        editCalls.push(args)
        return {}
      },
    }

    await handleSeatFilled(
      {
        pool,
        api: mockApi2 as any,
        queue: { enqueue: (fn: () => Promise<unknown>) => fn() } as any,
        chatId: -1001234567890n,
        botUsername: 'TestBot',
        miniappName: 'poker',
      },
      sngId,
    )
    expect(editCalls.length).toBe(1)
    expect(editCalls[0]![1]).toBe(88888)
  })
})
