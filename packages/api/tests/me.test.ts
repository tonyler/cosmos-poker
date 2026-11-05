import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import * as ledger from '@poker/ledger'
import { buildTestApp, login, TEST_DEPOSIT_ADDRESS } from './helpers.js'

let app: FastifyInstance
let tid = 300_000
const nextTid = () => tid++

beforeAll(async () => {
  app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
})
afterAll(() => app.close())

describe('GET /api/me', () => {
  it('returns 401 without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me' })
    expect(res.statusCode).toBe(401)
  })

  it('returns 401 with a bad/unknown token', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { Authorization: 'Bearer notarealtoken' },
    })
    expect(res.statusCode).toBe(401)
  })

  it('returns user info with balance as a STRING', async () => {
    const id = nextTid()
    const token = await login(app, id)

    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { Authorization: `Bearer ${token}` },
    })

    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)

    expect(body.telegramId).toBe(id)
    expect(body.memoCode).toHaveLength(6)
    expect(body.depositAddress).toBe(TEST_DEPOSIT_ADDRESS)

    // Critical: balanceUatom must be a string, never a JSON number
    expect(typeof body.balanceUatom).toBe('string')
    expect(body.balanceUatom).toBe('10000000')
  })

  it('balance reflects ledger entries', async () => {
    const id = nextTid()
    const token = await login(app, id)

    // Get the UUID for this user (buildApp already called ledger.init)
    const user = await ledger.getUserByTelegramId(BigInt(id))
    const houseId = await ledger.getHouseUserId()

    await ledger.post([
      { user_id: user!.id, amount_uatom: 500_000n, reason: 'deposit', idempotency_key: `me-dep-${id}` },
      { user_id: houseId, amount_uatom: -500_000n, reason: 'deposit', idempotency_key: `me-dep-${id}-h` },
    ])

    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { Authorization: `Bearer ${token}` },
    })

    const body = JSON.parse(res.payload)
    expect(body.balanceUatom).toBe('10500000')
    expect(typeof body.balanceUatom).toBe('string')
  })

  it('raw JSON contains no numeric amount fields', async () => {
    const id = nextTid()
    const token = await login(app, id)

    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { Authorization: `Bearer ${token}` },
    })

    // Check the raw JSON string — balanceUatom must be quoted (string), not bare number
    expect(res.payload).toMatch(/"balanceUatom"\s*:\s*"/)
    expect(res.payload).not.toMatch(/"balanceUatom"\s*:\s*\d/)
  })
})

describe('the welcome bonus', () => {
  it('counts in the balance but not in what can be withdrawn', async () => {
    const token = await login(app, nextTid())
    const me = JSON.parse((await app.inject({ method: 'GET', url: '/api/me', headers: { Authorization: `Bearer ${token}` } })).payload)
    expect(me.balanceUatom).toBe('10000000')
    expect(me.withdrawableUatom).toBe('0')
  })
})
