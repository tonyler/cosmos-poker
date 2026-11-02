import { describe, it, expect, beforeAll, inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { handleBalance } from '../src/commands/balance.js'
import { handleDeposit } from '../src/commands/deposit.js'

pg.types.setTypeParser(20, BigInt)

function makeCtx(chatType: 'private' | 'group' | 'supergroup', telegramId: bigint) {
  const sent: string[] = []
  const dms: { chatId: number | string; text: string }[] = []
  return {
    ctx: {
      chat: {
        id: chatType === 'private' ? Number(telegramId) : -1001234567890,
        type: chatType,
      },
      from: { id: Number(telegramId) },
      reply: async (text: string) => { sent.push(text) },
      api: {
        sendMessage: async (chatId: number | string, text: string) => {
          dms.push({ chatId, text })
        },
      },
    },
    sent,
    dms,
  }
}

describe('balance command', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    const databaseUrl = inject('botDbUrl')
    pool = new pg.Pool({ connectionString: databaseUrl })
    ledger.init({ connectionString: databaseUrl })
  })

  it('refuses in group chat and sends DM', async () => {
    const tgId = BigInt(Math.floor(Math.random() * 1e12))
    const { ctx, sent, dms } = makeCtx('group', tgId)
    await handleBalance(ctx as any, pool)
    expect(sent[0]).toMatch(/DM only|direct message/i)
    expect(dms.length).toBeGreaterThan(0)
    expect(dms[0]!.text).toMatch(/balance|ATOM/i)
  })

  it('responds in DM with balance', async () => {
    const tgId = BigInt(Math.floor(Math.random() * 1e12))
    const { ctx, sent } = makeCtx('private', tgId)
    await handleBalance(ctx as any, pool)
    expect(sent[0]).toMatch(/balance|ATOM/i)
  })

  it('deposit refuses in group chat and sends DM', async () => {
    const tgId = BigInt(Math.floor(Math.random() * 1e12))
    const { ctx, sent, dms } = makeCtx('group', tgId)
    await handleDeposit(ctx as any, pool, 'cosmos1test000000000000000000000000000000000')
    expect(sent[0]).toMatch(/DM only|direct message/i)
    expect(dms.length).toBeGreaterThan(0)
    expect(dms[0]!.text).toMatch(/deposit|address|memo/i)
  })

  it('deposit responds in DM', async () => {
    const tgId = BigInt(Math.floor(Math.random() * 1e12))
    const { ctx, sent } = makeCtx('private', tgId)
    await handleDeposit(ctx as any, pool, 'cosmos1test000000000000000000000000000000000')
    expect(sent[0]).toMatch(/address|memo/i)
  })
})
