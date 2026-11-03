import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { login, makeConfig } from './helpers.js'

pg.types.setTypeParser(20, BigInt)

const TEMPLATE_ID = 'bbbbbbbb-0000-0000-0000-000000000001'
const TG_ID = 8_882_001

let pool: pg.Pool
let app: Awaited<ReturnType<typeof buildApp>>

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  const redisUrl = inject('redisUrl')
  pool = new pg.Pool({ connectionString: databaseUrl })
  await pool.query(
    `INSERT INTO sng_templates (id, name, buyin_uatom, fee_uatom, max_players, max_per_table, starting_chips, blind_structure, payout_structure, active)
     VALUES ($1, 'Tournament API rules', 1000000, 0, 60, 6, 1000,
       '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":600000}]',
       '[{"place":1,"pctBps":10000}]', true)
     ON CONFLICT (id) DO NOTHING`, [TEMPLATE_ID],
  )
  app = await buildApp(makeConfig(databaseUrl, redisUrl))
})

afterAll(async () => {
  await app.close()
  await pool.end()
})

describe('Tournament creation API', () => {
  it('creates an event with an explicit registration deadline and returns it to the client', async () => {
    const token = await login(app, TG_ID)
    const { rows: [user] } = await pool.query<{ id: string }>(`SELECT id FROM users WHERE telegram_id = $1`, [TG_ID])
    const { rows: [house] } = await pool.query<{ id: string }>(`SELECT id FROM users WHERE telegram_id = 0`)
    await pool.query(
      `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
       VALUES ($1, 10000000, 'deposit', 'api:tournament:fund'), ($2, -10000000, 'deposit', 'api:tournament:fund:house')
       ON CONFLICT (idempotency_key) DO NOTHING`, [user.id, house.id],
    )
    const now = Date.now()
    const payload = {
      buyInAtom: '1', maxPlayers: 12,
      registrationClosesAt: new Date(now + 3_600_000).toISOString(),
      checkinOpensAt: new Date(now + 3_600_000).toISOString(),
      checkinClosesAt: new Date(now + 3_900_000).toISOString(),
      scheduledStartAt: new Date(now + 3_900_000).toISOString(),
      phases: [
        { maxPlayersPerTable: 4, advanceCount: 2 },
        { maxPlayersPerTable: 6, advanceCount: 0 },
      ],
    }
    const response = await app.inject({ method: 'POST', url: '/api/sngs/tournament', headers: { authorization: `Bearer ${token}` }, payload })
    expect(response.statusCode).toBe(201)
    const body = JSON.parse(response.payload)
    expect(body).toMatchObject({ tournamentType: 'event', status: 'open', registeredCount: 1, registrationClosesAt: payload.registrationClosesAt })
    const { rows: [stored] } = await pool.query<{ tournament_format: { version: number }; registration_closes_at: Date; prize_pool_uatom: bigint }>(
      `SELECT tournament_format, registration_closes_at, prize_pool_uatom FROM sngs WHERE id = $1`, [body.id],
    )
    expect(stored.tournament_format.version).toBe(1)
    expect(stored.registration_closes_at.toISOString()).toBe(payload.registrationClosesAt)
    expect(BigInt(stored.prize_pool_uatom)).toBe(0n)

    // The entry is paid now, so it must not also be held back as a reservation.
    const me = JSON.parse((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })).payload)
    expect(me.availableBalanceUatom).toBe(me.balanceUatom)
  })

  it('rejects an invalid deadline order before creating or charging an event', async () => {
    const token = await login(app, TG_ID + 1)
    const now = Date.now()
    const response = await app.inject({
      method: 'POST', url: '/api/sngs/tournament', headers: { authorization: `Bearer ${token}` },
      payload: {
        buyInAtom: '1', maxPlayers: 12,
        registrationClosesAt: new Date(now + 3_700_000).toISOString(),
        checkinOpensAt: new Date(now + 3_600_000).toISOString(),
        checkinClosesAt: new Date(now + 3_900_000).toISOString(),
        scheduledStartAt: new Date(now + 3_900_000).toISOString(),
        phases: [{ maxPlayersPerTable: 4, advanceCount: 2 }, { maxPlayersPerTable: 6, advanceCount: 0 }],
      },
    })
    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.payload).code).toBe('INVALID_SCHEDULE')
  })
})
