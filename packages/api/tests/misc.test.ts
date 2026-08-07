import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildTestApp, makeInitData } from './helpers.js'

// ─── Health routes ────────────────────────────────────────────────────────────

describe('Health routes', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
  })
  afterAll(() => app.close())

  it('GET /health returns ok without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toEqual({ ok: true })
  })

  it('GET /health/deep returns ok when both services are up', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/deep' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.ok).toBe(true)
    expect(body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true)
  })
})

// ─── Rate limiting ────────────────────────────────────────────────────────────

describe('Rate limiting', () => {
  it('POST /api/session returns 429 after 10 requests from the same IP', async () => {
    // Use a fresh app so its in-memory rate-limit bucket starts empty
    const freshApp = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))

    const codes: number[] = []
    for (let i = 0; i < 11; i++) {
      const res = await freshApp.inject({
        method: 'POST',
        url: '/api/session',
        // Invalid initData (fast path — no db hit needed to trigger the limit)
        payload: { initData: makeInitData(999_000 + i) },
      })
      codes.push(res.statusCode)
    }

    await freshApp.close()

    // First 10 succeed (200) or fail auth (401) — never 429
    expect(codes.slice(0, 10).every((c) => c !== 429)).toBe(true)
    // 11th must be rate-limited
    expect(codes[10]).toBe(429)
  })
})
