import { describe, it, expect, beforeAll, beforeEach, inject } from 'vitest'
import pg from 'pg'
import * as ledger from '@poker/ledger'
import { setUserSelfExclusion, getUserSelfExclusion, checkSelfExcluded } from '../src/db.js'

pg.types.setTypeParser(20, BigInt)

describe('self-exclusion', () => {
  let pool: pg.Pool
  let userId: string

  beforeAll(async () => {
    const databaseUrl = inject('botDbUrl')
    pool = new pg.Pool({ connectionString: databaseUrl })
    ledger.init({ connectionString: databaseUrl })
  })

  beforeEach(async () => {
    const tgId = BigInt(Math.floor(Math.random() * 1e12))
    const user = await ledger.createUser(tgId)
    userId = user.id
    await pool.query('UPDATE users SET self_excluded_until = NULL WHERE id = $1', [userId])
  })

  it('sets self_excluded_until in DB', async () => {
    const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    await setUserSelfExclusion(pool, userId, until)
    const stored = await getUserSelfExclusion(pool, userId)
    expect(stored).not.toBeNull()
    expect(stored!.getTime()).toBeGreaterThan(Date.now())
  })

  it('checkSelfExcluded returns true when excluded', async () => {
    const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    await setUserSelfExclusion(pool, userId, until)
    const excluded = await checkSelfExcluded(pool, userId)
    expect(excluded).toBe(true)
  })

  it('checkSelfExcluded returns false when exclusion is expired', async () => {
    const until = new Date(Date.now() - 1000)
    await setUserSelfExclusion(pool, userId, until)
    const excluded = await checkSelfExcluded(pool, userId)
    expect(excluded).toBe(false)
  })

  it('checkSelfExcluded returns false when no exclusion set', async () => {
    const excluded = await checkSelfExcluded(pool, userId)
    expect(excluded).toBe(false)
  })
})
