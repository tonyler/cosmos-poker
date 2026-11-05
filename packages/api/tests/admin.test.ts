import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { buildTestApp, makeConfig } from './helpers.js'

const TOKEN = 'a'.repeat(40)

describe('admin page', () => {
  let app: FastifyInstance
  let pool: pg.Pool

  beforeAll(async () => {
    app = await buildApp({ ...makeConfig(inject('databaseUrl'), inject('redisUrl')), ADMIN_TOKEN: TOKEN })
    pool = new pg.Pool({ connectionString: inject('databaseUrl') })
  })
  afterAll(async () => {
    await app.close()
    await pool.end()
  })

  const get = (url: string, token?: string) =>
    app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} })

  it('does not exist without ADMIN_TOKEN', async () => {
    const plain = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
    expect((await plain.inject({ method: 'GET', url: '/api/admin' })).statusCode).toBe(404)
    expect((await plain.inject({ method: 'GET', url: '/api/admin/overview' })).statusCode).toBe(404)
    await plain.close()
  })

  it('serves the page, but its data only with the right token', async () => {
    const page = await get('/api/admin')
    expect(page.statusCode).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect((await get('/api/admin/overview')).statusCode).toBe(401)
    expect((await get('/api/admin/overview', 'b'.repeat(40))).statusCode).toBe(401)
  })

  it('shows the books, paused games and open alerts', async () => {
    await pool.query(`INSERT INTO alerts (reason, detail) VALUES ('test alert', '{"sngId":"x"}')`)
    const res = await get('/api/admin/overview', TOKEN)
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(BigInt(body.books.cash_total) + BigInt(body.books.in_play_cash)).toBe(0n)
    expect(BigInt(body.books.bonus_total) + BigInt(body.books.in_play_bonus)).toBe(0n)
    expect(body.games).toEqual([])
    const alert = body.alerts.find((a: { reason: string }) => a.reason === 'test alert')
    expect(alert).toBeDefined()

    const done = await app.inject({ method: 'POST', url: `/api/admin/alerts/${alert.id}/resolve`, headers: { authorization: `Bearer ${TOKEN}` } })
    expect(done.statusCode).toBe(200)
    const after = JSON.parse((await get('/api/admin/overview', TOKEN)).payload)
    expect(after.alerts.some((a: { id: string }) => a.id === alert.id)).toBe(false)
  })

  it('refuses to resolve a game that is not paused', async () => {
    const post = (url: string) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${TOKEN}` } })
    expect((await post('/api/admin/games/not-a-uuid/refund')).statusCode).toBe(404)
    expect((await post('/api/admin/games/00000000-0000-0000-0000-000000000000/refund')).statusCode).toBe(409)
    expect((await post('/api/admin/games/00000000-0000-0000-0000-000000000000/explode')).statusCode).toBe(400)
  })
})
