import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import * as ledger from '@poker/ledger'
import { buildTestApp, login, userOf } from './helpers.js'

let app: FastifyInstance
let tid = 400_000
const nextTid = () => tid++

beforeAll(async () => {
  app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
})
afterAll(() => app.close())

// ─── helpers ──────────────────────────────────────────────────────────────────

async function seedEntries(userId: string, count: number, tagPrefix: string) {
  const houseId = await ledger.getHouseUserId()
  for (let i = 0; i < count; i++) {
    await ledger.post([
      {
        user_id: userId,
        amount_uatom: 1_000n,
        reason: 'deposit',
        idempotency_key: `${tagPrefix}-${i}`,
      },
      {
        user_id: houseId,
        amount_uatom: -1_000n,
        reason: 'deposit',
        idempotency_key: `${tagPrefix}-${i}-h`,
      },
    ])
  }
}

// ─── tests ────────────────────────────────────────────────────────────────────

describe('GET /api/ledger', () => {
  it('returns 401 without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/ledger' })
    expect(res.statusCode).toBe(401)
  })

  it('returns only the calling user\'s entries (isolation)', async () => {
    const idA = nextTid()
    const idB = nextTid()
    const tokenA = await login(app, idA)
    await login(app, idB) // register user B

    const userA = await userOf(idA)
    const userB = await userOf(idB)

    // Seed 3 entries for A and 2 for B
    await seedEntries(userA!.id, 3, `iso-a-${idA}`)
    await seedEntries(userB!.id, 2, `iso-b-${idB}`)

    const res = await app.inject({
      method: 'GET',
      url: '/api/ledger',
      headers: { Authorization: `Bearer ${tokenA}` },
    })

    expect(res.statusCode).toBe(200)
    const { entries } = JSON.parse(res.payload)

    // All entries belong to user A
    expect(entries.length).toBeGreaterThanOrEqual(3)
    // User B's id never appears
    for (const e of entries) {
      expect(e).not.toHaveProperty('user_id', userB!.id)
    }
  })

  it('id and amountUatom are strings (never JSON numbers)', async () => {
    const id = nextTid()
    const token = await login(app, id)
    const user = await userOf(id)
    await seedEntries(user!.id, 1, `str-${id}`)

    const res = await app.inject({
      method: 'GET',
      url: '/api/ledger',
      headers: { Authorization: `Bearer ${token}` },
    })

    const { entries } = JSON.parse(res.payload)
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      expect(typeof e.id).toBe('string')
      expect(typeof e.amountUatom).toBe('string')
    }
    // Verify raw JSON: amounts are quoted strings
    expect(res.payload).toMatch(/"amountUatom"\s*:\s*"/)
    expect(res.payload).not.toMatch(/"amountUatom"\s*:\s*\d/)
  })

  it('keyset pagination returns every entry exactly once', async () => {
    const id = nextTid()
    const token = await login(app, id)
    const user = await userOf(id)

    // Seed 12 entries; pagination limit = 5 → pages of 5, 5, 2
    await seedEntries(user!.id, 12, `page-${id}`)

    const allIds: string[] = []
    let cursor: string | null = null

    // Collect all pages
    for (let page = 0; page < 5; page++) {
      const url = cursor ? `/api/ledger?limit=5&cursor=${cursor}` : '/api/ledger?limit=5'
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { Authorization: `Bearer ${token}` },
      })
      const body = JSON.parse(res.payload)
      allIds.push(...body.entries.map((e: { id: string }) => e.id))
      cursor = body.nextCursor

      if (!cursor) break
    }

    // Every entry exactly once
    const count = (await ledger.getLedgerEntries(user!.id, { limit: 100 })).length
    expect(count).toBeGreaterThanOrEqual(12)
    expect(allIds).toHaveLength(count)
    expect(new Set(allIds).size).toBe(count)
    // nextCursor should be null after last page
    expect(cursor).toBeNull()
  })

  it('respects the limit query param', async () => {
    const id = nextTid()
    const token = await login(app, id)
    const user = await userOf(id)
    await seedEntries(user!.id, 5, `lim-${id}`)

    const res = await app.inject({
      method: 'GET',
      url: '/api/ledger?limit=3',
      headers: { Authorization: `Bearer ${token}` },
    })
    const { entries, nextCursor } = JSON.parse(res.payload)
    expect(entries).toHaveLength(3)
    expect(nextCursor).not.toBeNull()
  })
})

describe('GET /api/game-history', () => {
  it('excludes tables the player voluntarily unregistered from before start', async () => {
    const id = nextTid()
    const token = await login(app, id)
    const auth = { Authorization: `Bearer ${token}` }

    const created = await app.inject({
      method: 'POST',
      url: '/api/sngs',
      headers: auth,
      payload: { buyInAtom: '0', maxPlayers: 2 },
    })
    expect(created.statusCode).toBe(201)
    const { id: sngId } = JSON.parse(created.payload)

    const unreg = await app.inject({
      method: 'DELETE',
      url: `/api/sngs/${sngId}/register`,
      headers: auth,
    })
    expect(unreg.statusCode).toBe(200)

    const history = await app.inject({ method: 'GET', url: '/api/game-history', headers: auth })
    expect(history.statusCode).toBe(200)
    const rows = JSON.parse(history.payload) as { id: string }[]
    expect(rows.some(r => r.id === sngId)).toBe(false)
  })
})
