/**
 * Integration tests for GET /api/sngs/:id/hand-history
 *
 * The endpoint:
 *  - Requires authentication
 *  - Returns 409 while game is not finished
 *  - Returns 403 for non-participants
 *  - Returns 404 when no hand_history row exists yet
 *  - Returns full event log + placements for participants post-game
 */
import { afterAll, beforeAll, beforeEach, describe, it, expect } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, login } from './helpers.js'

pg.types.setTypeParser(20, BigInt)

const TEMPLATE_ID = 'cccccccc-0000-0000-0000-000000000001'
const SNG_ID      = 'cccccccc-0000-0000-0000-000000000002'
const TG_P1       = 9_991_001
const TG_P2       = 9_991_002
const TG_OTHER    = 9_991_003

let app: FastifyInstance
let pool: pg.Pool

const SAMPLE_EVENTS = [
  { seq: 0, type: 'hand_start', payload: { handNumber: 1, seedCommitment: 'a'.repeat(64) }, at: 0 },
  { seq: 1, type: 'cards_dealt', payload: { cards: ['Ah', 'Kd'] }, userId: 'p1', at: 1 },
  { seq: 2, type: 'cards_dealt', payload: { cards: ['2c', '3s'] }, userId: 'p2', at: 2 },
  { seq: 3, type: 'seed_reveal', payload: { seed: 'deadbeef'.repeat(8) }, at: 3 },
  { seq: 4, type: 'pot_awarded', payload: { amount: 40, reason: 'all_other_players_folded' }, userId: 'p1', at: 4 },
  { seq: 5, type: 'table_finished', payload: { placements: [] }, at: 5 },
]

const SAMPLE_PLACEMENTS = [{ userId: 'p1', place: 1 }, { userId: 'p2', place: 2 }]

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  app = await buildTestApp(databaseUrl, inject('redisUrl'))
  pool = new pg.Pool({ connectionString: databaseUrl })

  await pool.query(`
    INSERT INTO sng_templates (id, name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure)
    VALUES ($1, 'Hand History Test', 1000000, 50000, 2, 1500,
      '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]')
    ON CONFLICT (id) DO NOTHING
  `, [TEMPLATE_ID])
})

afterAll(async () => {
  await pool.end()
  await app.close()
})

beforeEach(async () => {
  // Clean up between tests
  await pool.query(`DELETE FROM hand_histories WHERE table_id = $1`, [SNG_ID])
  await pool.query(`DELETE FROM sng_registrations WHERE sng_id = $1`, [SNG_ID])
  await pool.query(`DELETE FROM sngs WHERE id = $1`, [SNG_ID])
})

async function seedFinishedSng(withHistory = true) {
  const p1 = await loginAndGetUserId(TG_P1)
  const p2 = await loginAndGetUserId(TG_P2)

  await pool.query(
    `INSERT INTO sngs (id, template_id, status, prize_pool_uatom, started_at, finished_at)
     VALUES ($1, $2, 'finished', 1000000, now(), now())`,
    [SNG_ID, TEMPLATE_ID],
  )
  await pool.query(
    `INSERT INTO sng_registrations (sng_id, user_id, finish_place, payout_uatom)
     VALUES ($1, $2, 1, 1000000), ($1, $3, 2, 0)`,
    [SNG_ID, p1.userId, p2.userId],
  )

  if (withHistory) {
    // Store actual user IDs in events
    const events = SAMPLE_EVENTS.map(e => ({
      ...e,
      userId: e.userId === 'p1' ? p1.userId : e.userId === 'p2' ? p2.userId : undefined,
    }))
    await pool.query(
      `INSERT INTO hand_histories (sng_id, table_id, event_log, final_state, placements)
       VALUES ($1, $1, $2, '{}', $3)`,
      [SNG_ID, JSON.stringify(events), JSON.stringify(SAMPLE_PLACEMENTS.map(p => ({ ...p, userId: p.place === 1 ? p1.userId : p2.userId })))],
    )
  }

  return { p1, p2 }
}

async function loginAndGetUserId(tgId: number) {
  const token = await login(app, tgId)
  const me = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })
  const userId = (JSON.parse(me.payload) as { id: string }).id
  return { token, userId }
}

describe('GET /api/sngs/:id/hand-history', () => {
  it('returns 401 without a token', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/sngs/${SNG_ID}/hand-history` })
    expect(res.statusCode).toBe(401)
  })

  it('returns 404 for non-existent SNG UUID', async () => {
    const { p1 } = await seedFinishedSng()
    const res = await app.inject({
      method: 'GET',
      url: '/api/sngs/00000000-0000-0000-0000-000000000000/hand-history',
      headers: { authorization: `Bearer ${p1.token}` },
    })
    expect(res.statusCode).toBe(404)
  })

  it('returns 404 for invalid UUID shape', async () => {
    const { p1 } = await seedFinishedSng()
    const res = await app.inject({
      method: 'GET',
      url: '/api/sngs/not-a-uuid/hand-history',
      headers: { authorization: `Bearer ${p1.token}` },
    })
    expect(res.statusCode).toBe(404)
  })

  it('returns 409 while game is still running', async () => {
    const p1Token = await login(app, TG_P1)
    const p1Id = JSON.parse((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${p1Token}` } })).payload).id
    const p2Token = await login(app, TG_P2)
    const p2Id = JSON.parse((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${p2Token}` } })).payload).id

    await pool.query(
      `INSERT INTO sngs (id, template_id, status, prize_pool_uatom, started_at)
       VALUES ($1, $2, 'running', 1000000, now())`,
      [SNG_ID, TEMPLATE_ID],
    )
    await pool.query(
      `INSERT INTO sng_registrations (sng_id, user_id) VALUES ($1, $2), ($1, $3)`,
      [SNG_ID, p1Id, p2Id],
    )

    const res = await app.inject({
      method: 'GET',
      url: `/api/sngs/${SNG_ID}/hand-history`,
      headers: { authorization: `Bearer ${p1Token}` },
    })
    expect(res.statusCode).toBe(409)
    expect(JSON.parse(res.payload).error).toMatch(/only available after the game finishes/i)
  })

  it('returns 403 for a user who did not participate', async () => {
    await seedFinishedSng()
    const otherToken = await login(app, TG_OTHER)
    const res = await app.inject({
      method: 'GET',
      url: `/api/sngs/${SNG_ID}/hand-history`,
      headers: { authorization: `Bearer ${otherToken}` },
    })
    expect(res.statusCode).toBe(403)
    expect(JSON.parse(res.payload).error).toMatch(/only participants/i)
  })

  it('returns 404 when finished but history not yet written', async () => {
    const { p1 } = await seedFinishedSng(false)  // no hand_histories row
    const res = await app.inject({
      method: 'GET',
      url: `/api/sngs/${SNG_ID}/hand-history`,
      headers: { authorization: `Bearer ${p1.token}` },
    })
    expect(res.statusCode).toBe(404)
  })

  it('returns events and placements for a participant', async () => {
    const { p1 } = await seedFinishedSng()
    const res = await app.inject({
      method: 'GET',
      url: `/api/sngs/${SNG_ID}/hand-history`,
      headers: { authorization: `Bearer ${p1.token}` },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload) as {
      tableId: string
      sngId: string
      events: unknown[]
      placements: { userId: string; place: number }[]
    }
    expect(body.tableId).toBe(SNG_ID)
    expect(body.sngId).toBe(SNG_ID)
    expect(Array.isArray(body.events)).toBe(true)
    expect(body.events.length).toBeGreaterThan(0)
    expect(Array.isArray(body.placements)).toBe(true)
    expect(body.placements).toHaveLength(2)
    expect(body.placements.some(p => p.place === 1)).toBe(true)
  })

  it('p2 can also fetch the same history', async () => {
    const { p2 } = await seedFinishedSng()
    const res = await app.inject({
      method: 'GET',
      url: `/api/sngs/${SNG_ID}/hand-history`,
      headers: { authorization: `Bearer ${p2.token}` },
    })
    expect(res.statusCode).toBe(200)
  })

  it('redacts opponent hole cards AND strips seed_reveal so mucked hands cannot be reconstructed', async () => {
    const { p1, p2 } = await seedFinishedSng()
    const res = await app.inject({
      method: 'GET',
      url: `/api/sngs/${SNG_ID}/hand-history`,
      headers: { authorization: `Bearer ${p1.token}` },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload) as { events: Array<{ type: string; userId?: string; payload: Record<string, unknown> }> }

    // Own cards stay visible
    const ownDeal = body.events.find(e => e.type === 'cards_dealt' && e.userId === p1.userId)
    expect(ownDeal?.payload.cards).toEqual(['Ah', 'Kd'])

    // Opponent cards are redacted
    const oppDeal = body.events.find(e => e.type === 'cards_dealt' && e.userId === p2.userId)
    expect(oppDeal?.payload.cards).toBeUndefined()
    expect(oppDeal?.payload.cardCount).toBe(2)

    // seed_reveal must NOT be returned (otherwise shuffleWithSeed reveals opponent mucked cards)
    expect(body.events.some(e => e.type === 'seed_reveal')).toBe(false)
    expect(res.payload).not.toContain('deadbeef')
  })
})
