import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { makeConfig, login } from './helpers.js'

pg.types.setTypeParser(20, BigInt)

// Fixed UUIDs scoped to this test file — chosen to not collide with misc.test.ts
const TEMPLATE_ID = 'aaaaaaaa-0000-0000-0000-000000000001'
const SNG_ID      = 'aaaaaaaa-0000-0000-0000-000000000002'
const BUYIN       = 1_000_000n
const FEE         =    50_000n
const TG_A        = 8_881_001
const TG_B        = 8_881_002

let pool: pg.Pool
let databaseUrl: string
let redisUrl: string

beforeAll(async () => {
  databaseUrl = inject('databaseUrl')
  redisUrl = inject('redisUrl')
  pool = new pg.Pool({ connectionString: databaseUrl })

  // Seed the template (idempotent)
  await pool.query(`
    INSERT INTO sng_templates (id, name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure, payout_structure)
    VALUES ($1, 'LaunchRoom Failure Test', $2, $3, 2, 1000, '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]', '[{"place":1,"pctBps":7000},{"place":2,"pctBps":3000}]')
    ON CONFLICT (id) DO NOTHING
  `, [TEMPLATE_ID, String(BUYIN), String(FEE)])
})

afterAll(async () => {
  await pool.end()
})

describe('POST /api/sngs/:id/register — launchRoom failure', () => {
  it('gateway call throws → SNG moves to needs_review, players remain charged, no room', async () => {
    // Reset state for this test
    await pool.query(`DELETE FROM sng_registrations WHERE sng_id = $1`, [SNG_ID])
    await pool.query(`DELETE FROM room_registry WHERE table_id = $1`, [SNG_ID])
    await pool.query(`DELETE FROM sngs WHERE id = $1`, [SNG_ID])
    await pool.query(`INSERT INTO sngs (id, template_id, status, tournament_type) VALUES ($1, $2, 'registering', 'sng')`, [SNG_ID, TEMPLATE_ID])
    await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id IN ($1, $2))`, [TG_A, TG_B])
    await pool.query(`DELETE FROM users WHERE telegram_id IN ($1, $2)`, [TG_A, TG_B])

    // App with a gateway that always fails — tests the retry-then-needs_review path
    const app = await buildApp(makeConfig(databaseUrl, redisUrl), {
      onSngStarted: async () => { throw new Error('gateway down') },
      turnTimeoutMs: 30_000,
    })

    const tokenA = await login(app, TG_A)
    const tokenB = await login(app, TG_B)

    // Fund both users directly (bypasses API since there is no funding endpoint in tests)
    const { rows: [{ id: houseId }] } = await pool.query(`SELECT id FROM users WHERE telegram_id = 0`)
    const { rows: [{ id: userAId }] } = await pool.query(`SELECT id FROM users WHERE telegram_id = $1`, [TG_A])
    const { rows: [{ id: userBId }] } = await pool.query(`SELECT id FROM users WHERE telegram_id = $1`, [TG_B])
    const fund = BUYIN + FEE + 1_000_000n  // buffer above buyin+fee

    for (const [uid, key] of [[userAId, 'lf:a'], [userBId, 'lf:b']] as const) {
      await pool.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key) VALUES ($1, $2, 'deposit', $3)`,
        [uid, String(fund), key],
      )
      await pool.query(
        `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key) VALUES ($1, $2, 'deposit', $3)`,
        [houseId, String(-fund), `${key}:house`],
      )
    }

    // Register user A — SNG stays 'registering'
    const r1 = await app.inject({
      method: 'POST',
      url: `/api/sngs/${SNG_ID}/register`,
      headers: { authorization: `Bearer ${tokenA}` },
    })
    expect(r1.statusCode).toBe(200)

    // Register user B — fills the SNG, triggers launchRoom which fails all 3 retries.
    // Registration itself succeeded, so the endpoint still returns 200.
    const r2 = await app.inject({
      method: 'POST',
      url: `/api/sngs/${SNG_ID}/register`,
      headers: { authorization: `Bearer ${tokenB}` },
    })
    expect(r2.statusCode).toBe(200)
    expect(JSON.parse(r2.payload).started).toBe(true)

    // SNG must be needs_review — gateway was unreachable and all retries exhausted
    const { rows: [sngRow] } = await pool.query(`SELECT status FROM sngs WHERE id = $1`, [SNG_ID])
    expect(sngRow.status).toBe('needs_review')

    // Both registrations still exist — players ARE charged; no auto-refund
    const { rows: regs } = await pool.query(
      `SELECT * FROM sng_registrations WHERE sng_id = $1 AND unregistered_at IS NULL`,
      [SNG_ID],
    )
    expect(regs).toHaveLength(2)

    // No live in-memory room exists (gateway never got the call)
    // We can only verify via room_registry — it was written, then marked needs_review
    const { rows: regRows } = await pool.query(`SELECT status FROM room_registry WHERE table_id = $1`, [SNG_ID])
    if (regRows.length > 0) {
      expect(regRows[0].status).toBe('needs_review')
    }

    await app.close()
  })
})
