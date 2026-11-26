import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, login, userOf } from './helpers.js'

let pool: pg.Pool
let app: FastifyInstance

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: inject('databaseUrl') })
  await pool.query(`
    INSERT INTO sng_templates (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure)
    VALUES ('Tournament test', 0, 0, 6, 1000, '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]')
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
    const list = (await app.inject({ method: 'GET', url: '/api/sngs', headers: auth })).json() as { id: string; status: string; myTableId?: string | null; tablesLeft?: number }[]
    expect(list.find(x => x.id === created.id)).toMatchObject({ status: 'running', myTableId: null, tablesLeft: 0 })
    const detail = (await app.inject({ method: 'GET', url: `/api/sngs/${created.id}`, headers: auth })).json()
    expect(detail).toMatchObject({ myTableId: null, tablesLeft: 0 })
  })

  it('reports TABLE_SIZE for tournament child tables and exposes hand-history only after finish', async () => {
    const tokenA = await login(app, 7_770_010)
    const tokenB = await login(app, 7_770_011)
    const authA = { authorization: `Bearer ${tokenA}` }
    const authB = { authorization: `Bearer ${tokenB}` }

    const created = (await app.inject({
      method: 'POST', url: '/api/sngs', headers: authA,
      payload: { buyInAtom: '0', startsAt: new Date(Date.now() + 3_600_000).toISOString() },
    })).json()

    // Create a child table linked to the parent tournament's 36-player template
    const { rows: [tRow] } = await pool.query<{ template_id: string }>(`SELECT template_id FROM sngs WHERE id = $1`, [created.id])
    const { rows: [child] } = await pool.query<{ id: string }>(
      `INSERT INTO sngs (template_id, status, parent_id, round) VALUES ($1, 'running', $2, 1) RETURNING id`,
      [tRow!.template_id, created.id],
    )
    const userA = await userOf(7_770_010)
    await pool.query(`INSERT INTO sng_registrations (sng_id, user_id) VALUES ($1, $2)`, [child!.id, userA!.id])

    const childDetail = await app.inject({ method: 'GET', url: `/api/sngs/${child!.id}`, headers: authA })
    expect(childDetail.statusCode).toBe(200)
    expect(childDetail.json()).toMatchObject({ id: child!.id, parentId: created.id, maxPlayers: 6 })

    // Hand history is rejected while running
    const whileRunning = await app.inject({ method: 'GET', url: `/api/sngs/${child!.id}/hand-history`, headers: authA })
    expect(whileRunning.statusCode).toBe(409)

    // Finish child table and insert hand history
    await pool.query(`UPDATE sngs SET status = 'finished', finished_at = now() WHERE id = $1`, [child!.id])
    await pool.query(
      `INSERT INTO hand_histories (sng_id, table_id, event_log, final_state, placements) VALUES ($1, $1, $2, '{}', $3)`,
      [child!.id, JSON.stringify([{ seq: 1, type: 'hand_start', payload: { handNumber: 1 } }]), JSON.stringify([{ userId: userA!.id, place: 1 }])],
    )

    // Non-participant cannot fetch hand history
    const forbidden = await app.inject({ method: 'GET', url: `/api/sngs/${child!.id}/hand-history`, headers: authB })
    expect(forbidden.statusCode).toBe(403)

    // Participant receives full event log
    const ok = await app.inject({ method: 'GET', url: `/api/sngs/${child!.id}/hand-history`, headers: authA })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({
      tableId: child!.id,
      sngId: child!.id,
      placements: [{ userId: userA!.id, place: 1 }],
      events: [{ seq: 1, type: 'hand_start', payload: { handNumber: 1 } }],
    })
  })
})
