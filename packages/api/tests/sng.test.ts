import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { makeConfig, login, testWallet } from './helpers.js'

pg.types.setTypeParser(20, BigInt)

// Fixed UUIDs scoped to this test file — chosen to not collide with misc.test.ts
const FREE_TEMPLATE_ID = 'aaaaaaaa-0000-0000-0000-000000000001'
const FREE_SNG_ID      = 'aaaaaaaa-0000-0000-0000-000000000002'
const LEGACY_TPL_ID    = 'aaaaaaaa-0000-0000-0000-000000000003'
const LEGACY_SNG_ID    = 'aaaaaaaa-0000-0000-0000-000000000004'
const TG_A             = 8_881_001
const TG_B             = 8_881_002

let pool: pg.Pool
let databaseUrl: string
let redisUrl: string

beforeAll(async () => {
  databaseUrl = inject('databaseUrl')
  redisUrl = inject('redisUrl')
  pool = new pg.Pool({ connectionString: databaseUrl })

  // Seed free & legacy fee-bearing templates (idempotent)
  await pool.query(`
    INSERT INTO sng_templates (id, name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure)
    VALUES
      ($1, 'LaunchRoom Failure Test (Free)', 0, 0, 2, 1000, '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]'),
      ($2, 'Legacy Fee Template', 1000000, 50000, 2, 1000, '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]')
    ON CONFLICT (id) DO NOTHING
  `, [FREE_TEMPLATE_ID, LEGACY_TPL_ID])
})

afterAll(async () => {
  await pool.end()
})

describe('POST /api/sngs/:id/register — gateway unreachable & legacy rejection', () => {
  it('the free game stays running and its room stays recorded, for the gateway to start', async () => {
    await pool.query(`DELETE FROM sng_registrations WHERE sng_id = $1`, [FREE_SNG_ID])
    await pool.query(`DELETE FROM room_registry WHERE table_id = $1`, [FREE_SNG_ID])
    await pool.query(`DELETE FROM sngs WHERE id = $1`, [FREE_SNG_ID])
    await pool.query(`INSERT INTO sngs (id, template_id, status) VALUES ($1, $2, 'registering')`, [FREE_SNG_ID, FREE_TEMPLATE_ID])
    const wallets = [(await testWallet(TG_A)).address, (await testWallet(TG_B)).address]
    await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE wallet_address = ANY($1))`, [wallets])
    await pool.query(`DELETE FROM users WHERE wallet_address = ANY($1)`, [wallets])

    // App with a gateway that always fails (down for a restart, say)
    const app = await buildApp(makeConfig(databaseUrl, redisUrl), {
      onSngStarted: async () => { throw new Error('gateway down') },
      turnTimeoutMs: 30_000,
    })

    try {
      const tokenA = await login(app, TG_A)
      const tokenB = await login(app, TG_B)

      // Register user A — SNG stays 'registering'
      const r1 = await app.inject({
        method: 'POST',
        url: `/api/sngs/${FREE_SNG_ID}/register`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expect(r1.statusCode).toBe(200)

      // Register user B — fills the SNG and launches it; the gateway call fails.
      // Registration itself succeeded, so the endpoint still returns 200.
      const r2 = await app.inject({
        method: 'POST',
        url: `/api/sngs/${FREE_SNG_ID}/register`,
        headers: { authorization: `Bearer ${tokenB}` },
      })
      expect(r2.statusCode).toBe(200)
      expect(JSON.parse(r2.payload).started).toBe(true)

      // Nothing is paused: the room is recorded, and the gateway starts every
      // recorded room it isn't running.
      const { rows: [sngRow] } = await pool.query(`SELECT status FROM sngs WHERE id = $1`, [FREE_SNG_ID])
      expect(sngRow.status).toBe('running')
      const { rows: regRows } = await pool.query(`SELECT status FROM room_registry WHERE table_id = $1`, [FREE_SNG_ID])
      expect(regRows.map(r => r.status)).toEqual(['running'])

      const { rows: regs } = await pool.query(
        `SELECT * FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
        [FREE_SNG_ID],
      )
      expect(regs).toHaveLength(2)
    } finally {
      await app.close()
    }
  })

  it('rejects registration on legacy fee-bearing templates with 409', async () => {
    await pool.query(`DELETE FROM sng_registrations WHERE sng_id = $1`, [LEGACY_SNG_ID])
    await pool.query(`DELETE FROM sngs WHERE id = $1`, [LEGACY_SNG_ID])
    await pool.query(`INSERT INTO sngs (id, template_id, status) VALUES ($1, $2, 'registering')`, [LEGACY_SNG_ID, LEGACY_TPL_ID])

    const app = await buildApp(makeConfig(databaseUrl, redisUrl))
    try {
      const tokenA = await login(app, TG_A)
      const res = await app.inject({
        method: 'POST',
        url: `/api/sngs/${LEGACY_SNG_ID}/register`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expect(res.statusCode).toBe(409)
    } finally {
      await app.close()
    }
  })
})
