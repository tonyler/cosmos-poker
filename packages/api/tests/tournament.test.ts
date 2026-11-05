import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, login } from './helpers.js'

let pool: pg.Pool
let app: FastifyInstance

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: inject('databaseUrl') })
  await pool.query(`
    INSERT INTO sng_templates (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure, payout_structure)
    VALUES ('Tournament test', 0, 0, 6, 1000, '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]', '[{"place":1,"pctBps":10000}]')
  `)
  app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
})

afterAll(async () => {
  await app.close()
  await pool.end()
})

describe('POST /api/sngs with startsAt', () => {
  it('creates a tournament and registers its creator', async () => {
    const token = await login(app, 7_770_001)
    const startsAt = new Date(Date.now() + 3_600_000).toISOString()
    const created = await app.inject({
      method: 'POST', url: '/api/sngs', headers: { authorization: `Bearer ${token}` },
      payload: { buyInAtom: '0', startsAt },
    })
    expect(created.statusCode).toBe(201)
    const body = created.json()
    expect(body).toMatchObject({ status: 'open', maxPlayers: 36, registeredCount: 1, myRegistered: true, parentId: null })
    expect(new Date(body.startsAt).toISOString()).toBe(startsAt)

    const detail = await app.inject({ method: 'GET', url: `/api/sngs/${body.id}`, headers: { authorization: `Bearer ${token}` } })
    expect(detail.json()).toMatchObject({ id: body.id, myTableId: null })
  })

  it('rejects a start time in the past and table-only options', async () => {
    const token = await login(app, 7_770_002)
    const past = await app.inject({
      method: 'POST', url: '/api/sngs', headers: { authorization: `Bearer ${token}` },
      payload: { buyInAtom: '0', startsAt: new Date(Date.now() - 60_000).toISOString() },
    })
    expect(past.statusCode).toBe(400)
    const bots = await app.inject({
      method: 'POST', url: '/api/sngs', headers: { authorization: `Bearer ${token}` },
      payload: { buyInAtom: '0', startsAt: new Date(Date.now() + 60_000).toISOString(), addBots: true },
    })
    expect(bots.statusCode).toBe(400)
  })

  it('keeps your live tournament in the list and lets you play tables meanwhile', async () => {
    const token = await login(app, 7_770_003)
    const auth = { authorization: `Bearer ${token}` }
    const created = (await app.inject({
      method: 'POST', url: '/api/sngs', headers: auth,
      payload: { buyInAtom: '0', startsAt: new Date(Date.now() + 3_600_000).toISOString() },
    })).json()

    // Registered for a tournament, you can still open a table.
    const table = await app.inject({ method: 'POST', url: '/api/sngs', headers: auth, payload: { buyInAtom: '0', maxPlayers: 2 } })
    expect(table.statusCode).toBe(201)
    // But not a second tournament.
    const second = await app.inject({
      method: 'POST', url: '/api/sngs', headers: auth,
      payload: { buyInAtom: '0', startsAt: new Date(Date.now() + 3_600_000).toISOString() },
    })
    expect(second.statusCode).toBe(409)

    await pool.query(`UPDATE sngs SET status = 'running' WHERE id = $1`, [created.id])
    const list = (await app.inject({ method: 'GET', url: '/api/sngs', headers: auth })).json() as { id: string; status: string }[]
    expect(list.find(x => x.id === created.id)?.status).toBe('running')
    const detail = (await app.inject({ method: 'GET', url: `/api/sngs/${created.id}`, headers: auth })).json()
    expect(detail).toMatchObject({ myTableId: null, tablesLeft: 0 })
  })
})
