import { describe, it, expect } from 'vitest'
import { requireAdmin } from '../src/commands/admin.js'

describe('admin guard', () => {
  const ADMIN_ID = 123456789n

  function makeCtx(telegramId: bigint) {
    const replies: string[] = []
    return {
      ctx: {
        from: { id: Number(telegramId) },
        reply: async (text: string) => { replies.push(text) },
      },
      replies,
    }
  }

  it('rejects non-admin user and returns false', async () => {
    const { ctx, replies } = makeCtx(999n)
    const result = await requireAdmin(ctx as any, ADMIN_ID)
    expect(result).toBe(false)
    expect(replies[0]).toMatch(/not authorized|admin only/i)
  })

  it('allows admin user and returns true', async () => {
    const { ctx, replies } = makeCtx(ADMIN_ID)
    const result = await requireAdmin(ctx as any, ADMIN_ID)
    expect(result).toBe(true)
    expect(replies.length).toBe(0)
  })

  it('rejects user id 0 (unauthenticated)', async () => {
    const { ctx, replies } = makeCtx(0n)
    const result = await requireAdmin(ctx as any, ADMIN_ID)
    expect(result).toBe(false)
  })

  it('rejects another non-admin with correct message', async () => {
    const { ctx, replies } = makeCtx(42n)
    const result = await requireAdmin(ctx as any, ADMIN_ID)
    expect(result).toBe(false)
    expect(replies[0]).toBeTruthy()
  })
})
