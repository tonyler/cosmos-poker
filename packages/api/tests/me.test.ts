import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, login, testWallet } from './helpers.js'

let app: FastifyInstance
let tid = 300_000
const nextTid = () => tid++

beforeAll(async () => {
  app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
})
afterAll(() => app.close())

describe('GET & PATCH /api/me', () => {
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

  it('returns wallet identity and active game pointers without custodial balances', async () => {
    const id = nextTid()
    const token = await login(app, id)

    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { Authorization: `Bearer ${token}` },
    })

    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)

    expect(body).toMatchObject({
      walletAddress: (await testWallet(id)).address,
      telegramId: null,
      isAdmin: false,
      activeGameId: null,
      activeChessMatchId: null,
    })
    expect(typeof body.id).toBe('string')
    expect(body).not.toHaveProperty('balanceUatom')
    expect(body).not.toHaveProperty('depositAddress')
  })

  it('updates displayName and customPhoto via PATCH /api/me and rejects invalid values', async () => {
    const id = nextTid()
    const token = await login(app, id)
    const headers = { Authorization: `Bearer ${token}` }

    const updated = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers,
      payload: { displayName: 'Alice', customPhoto: 'https://example.com/avatar.png' },
    })
    expect(updated.statusCode).toBe(200)
    expect(JSON.parse(updated.payload)).toEqual({
      displayName: 'Alice',
      customPhoto: 'https://example.com/avatar.png',
    })

    const badPhoto = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers,
      payload: { customPhoto: 'javascript:alert(1)' },
    })
    expect(badPhoto.statusCode).toBe(400)

    const tooLongName = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers,
      payload: { displayName: 'x'.repeat(33) },
    })
    expect(tooLongName.statusCode).toBe(400)
  })
})
