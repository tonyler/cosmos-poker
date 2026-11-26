import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, testWallet, login } from './helpers.js'

// ─── Health routes ────────────────────────────────────────────────────────────

describe('Health routes', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
  })
  afterAll(() => app.close())

  it('GET /health returns readiness without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.ok).toBe(true)
    expect(body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true)
  })

  it('GET /health/live returns process liveness without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/live' })
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toEqual({ ok: true })
  })

  it('GET /health/deep returns ok when both services are up', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/deep' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.ok).toBe(true)
    expect(body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true)
    // solvency is null when RPC_URL is not configured (test env)
    expect('solvency' in body).toBe(true)
    // The watcher has never polled here: cursor present, no heartbeat yet
    expect(body.watcher).toMatchObject({ lastHeight: 0, polledAt: null })
  })
})

// ─── BigInt serialization sweep ───────────────────────────────────────────────

describe('BigInt serialization — SNG routes', () => {
  let app: FastifyInstance
  let pool: pg.Pool

  beforeAll(async () => {
    const databaseUrl = inject('databaseUrl')
    app = await buildTestApp(databaseUrl, inject('redisUrl'))
    pool = new pg.Pool({ connectionString: databaseUrl })

    // Seed a template + SNG so bigint fields appear in responses
    await pool.query(`
      INSERT INTO sng_templates (id, name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure)
      VALUES ('00000000-0000-0000-0000-000000000001', 'Test SNG', 1000000, 5000, 2, 1000, '[]')
      ON CONFLICT DO NOTHING
    `)
    await pool.query(`
      INSERT INTO sngs (id, template_id, prize_pool_uatom)
      VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 9999999999999)
      ON CONFLICT DO NOTHING
    `)
  })

  afterAll(async () => {
    await pool.end()
    await app.close()
  })

  it('GET /api/sngs returns valid JSON with string bigint fields', async () => {
    const token = await login(app, 42000001)
    const res = await app.inject({
      method: 'GET',
      url: '/api/sngs',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(res.statusCode).toBe(200)
    // Must parse without throwing
    const body = JSON.parse(res.payload)
    expect(Array.isArray(body)).toBe(true)
    // prize_pool_uatom must be a string, not a number (bigint safety)
    for (const s of body) {
      expect(typeof s.prize_pool_uatom).toBe('string')
    }
  })

  it('GET /api/sngs/:id returns valid JSON with string bigint fields', async () => {
    const token = await login(app, 42000002)
    const res = await app.inject({
      method: 'GET',
      url: '/api/sngs/00000000-0000-0000-0000-000000000002',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(typeof body.prize_pool_uatom).toBe('string')
    expect(typeof body.template.buyin_uatom).toBe('string')
    expect(typeof body.template.fee_uatom).toBe('string')
  })
})

// ─── Rate limiting ────────────────────────────────────────────────────────────

describe('Rate limiting', () => {
  /** Ask for sign-in challenges in a fresh app (its in-memory rate-limit bucket
   * starts empty). Every request arrives from one address, as behind nginx. */
  const challengeCodes = async (wallets: number[]) => {
    const freshApp = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
    const codes: number[] = []
    for (const n of wallets) {
      const { address } = await testWallet(n)
      const res = await freshApp.inject({ method: 'POST', url: '/api/session/wallet/challenge', payload: { address } })
      codes.push(res.statusCode)
    }
    await freshApp.close()
    return codes
  }

  it('wallet sign-in returns 429 after 10 attempts for the same wallet', async () => {
    const codes = await challengeCodes(Array.from({ length: 11 }, () => 998_001))
    expect(codes.slice(0, 10).every((c) => c !== 429)).toBe(true)
    expect(codes[10]).toBe(429)
  })

  it('many players signing in from one address at once are not limited', async () => {
    const codes = await challengeCodes(Array.from({ length: 40 }, (_, i) => 997_000 + i))
    expect(codes.filter((c) => c === 429)).toHaveLength(0)
  })
})
