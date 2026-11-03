import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import {
  formatAtom,
  checkSolvency,
  close,
  createUser,
  getBalance,
  getHouseUserId,
  getUserByMemoCode,
  getUserByTelegramId,
  init,
  post,
  type NewEntry,
} from '../src/index.js'

// Each test uses a unique telegram_id to avoid cross-test interference
let tid = 100_000n
const nextTid = () => tid++

beforeAll(() => {
  const databaseUrl = inject('databaseUrl')
  init({ connectionString: databaseUrl, max: 20 })
})

afterAll(() => close())

// ─── User management ─────────────────────────────────────────────────────────

describe('createUser', () => {
  it('returns a user with a valid memo_code', async () => {
    const user = await createUser(nextTid())
    expect(user.id).toBeTruthy()
    expect(user.memo_code).toHaveLength(6)
    expect(user.memo_code).toMatch(/^[A-Z0-9]+$/)
  })

  it('getUserByTelegramId finds the created user', async () => {
    const t = nextTid()
    const created = await createUser(t)
    const found = await getUserByTelegramId(t)
    expect(found?.id).toBe(created.id)
  })

  it('getUserByMemoCode finds the created user', async () => {
    const created = await createUser(nextTid())
    const found = await getUserByMemoCode(created.memo_code)
    expect(found?.id).toBe(created.id)
  })

  it('returns null for unknown telegram_id', async () => {
    expect(await getUserByTelegramId(9_999_999n)).toBeNull()
  })
})

// ─── Balance ─────────────────────────────────────────────────────────────────

describe('getBalance', () => {
  it('is 0 for a new user', async () => {
    const user = await createUser(nextTid())
    expect(await getBalance(user.id)).toBe(0n)
  })

  it('sums correctly across many entries', async () => {
    const user = await createUser(nextTid())
    const houseId = await getHouseUserId()
    const uid = user.id

    // Deposit 1 000 000 uatom
    await post([
      { user_id: uid, amount_uatom: 1_000_000n, reason: 'deposit', idempotency_key: `bal-deposit-${uid}` },
      { user_id: houseId, amount_uatom: -1_000_000n, reason: 'deposit', idempotency_key: `bal-deposit-${uid}-h` },
    ])

    // 5 × buy-in of 100 000
    for (let i = 0; i < 5; i++) {
      await post([
        { user_id: uid, amount_uatom: -100_000n, reason: 'buyin', idempotency_key: `bal-buyin-${uid}-${i}` },
        { user_id: houseId, amount_uatom: 100_000n, reason: 'buyin', idempotency_key: `bal-buyin-${uid}-${i}-h` },
      ])
    }

    // 1 000 000 − 5 × 100 000 = 500 000
    expect(await getBalance(uid)).toBe(500_000n)
  })
})

// ─── Idempotency ─────────────────────────────────────────────────────────────

describe('idempotency', () => {
  it('duplicate key is a no-op and does not double-credit', async () => {
    const user = await createUser(nextTid())
    const houseId = await getHouseUserId()
    const uid = user.id

    const batch: NewEntry[] = [
      { user_id: uid, amount_uatom: 500n, reason: 'deposit', idempotency_key: `idem-${uid}-u` },
      { user_id: houseId, amount_uatom: -500n, reason: 'deposit', idempotency_key: `idem-${uid}-h` },
    ]

    const first = await post(batch)
    const second = await post(batch)

    // Returns the same entry IDs both times
    expect(second.map((e) => e.id).sort()).toEqual(first.map((e) => e.id).sort())
    // Balance credited exactly once
    expect(await getBalance(uid)).toBe(500n)
  })

  it('concurrent posts with the same key credit exactly once', async () => {
    const user = await createUser(nextTid())
    const houseId = await getHouseUserId()
    const uid = user.id

    // Seed enough balance so debits don't overdraft
    await post([
      { user_id: uid, amount_uatom: 10_000n, reason: 'deposit', idempotency_key: `conc-seed-${uid}` },
      { user_id: houseId, amount_uatom: -10_000n, reason: 'deposit', idempotency_key: `conc-seed-${uid}-h` },
    ])

    const batch: NewEntry[] = [
      { user_id: uid, amount_uatom: -1_000n, reason: 'buyin', idempotency_key: `conc-buyin-${uid}` },
      { user_id: houseId, amount_uatom: 1_000n, reason: 'buyin', idempotency_key: `conc-buyin-${uid}-h` },
    ]

    // 20 concurrent posts of the identical batch; maxRetries bumped for contention
    const results = await Promise.all(
      Array.from({ length: 20 }, () => post(batch, { maxRetries: 10 })),
    )

    // Every call must return the same set of entry IDs
    const canonicalIds = results[0].map((e) => e.id).sort()
    for (const r of results) {
      expect(r.map((e) => e.id).sort()).toEqual(canonicalIds)
    }

    // Debit applied exactly once: 10 000 − 1 000 = 9 000
    expect(await getBalance(uid)).toBe(9_000n)
  })
})

// ─── Overdraft protection ─────────────────────────────────────────────────────

describe('overdraft protection', () => {
  it('rolls back the entire batch when a user would go negative', async () => {
    const user = await createUser(nextTid())
    const houseId = await getHouseUserId()
    const uid = user.id

    // Give user 1 000
    await post([
      { user_id: uid, amount_uatom: 1_000n, reason: 'deposit', idempotency_key: `od-seed-${uid}` },
      { user_id: houseId, amount_uatom: -1_000n, reason: 'deposit', idempotency_key: `od-seed-${uid}-h` },
    ])

    // Attempt to withdraw 2 000 (overdraft)
    await expect(
      post([
        { user_id: uid, amount_uatom: -2_000n, reason: 'withdrawal', idempotency_key: `od-wd-${uid}` },
        { user_id: houseId, amount_uatom: 2_000n, reason: 'withdrawal', idempotency_key: `od-wd-${uid}-h` },
      ]),
    ).rejects.toThrow('Overdraft')

    // Balance must be unchanged — no partial rows
    expect(await getBalance(uid)).toBe(1_000n)
  })

  it('multi-entry batch is atomic — nothing lands when balance check fails', async () => {
    const user = await createUser(nextTid())
    const uid = user.id

    // User starts with 0. Batch: +100 credit then −500 debit → net −400 → overdraft
    await expect(
      post([
        { user_id: uid, amount_uatom: 100n, reason: 'deposit', idempotency_key: `atomic-a-${uid}` },
        { user_id: uid, amount_uatom: -500n, reason: 'withdrawal', idempotency_key: `atomic-b-${uid}` },
      ]),
    ).rejects.toThrow('Overdraft')

    // Neither entry should persist
    expect(await getBalance(uid)).toBe(0n)
  })

  it('house account is allowed to go negative', async () => {
    const houseId = await getHouseUserId()
    const key = `house-neg-${Date.now()}-${Math.random()}`

    // Large debit on house — must not throw
    await expect(
      post([{ user_id: houseId, amount_uatom: -999_999_999n, reason: 'adjustment', idempotency_key: key }]),
    ).resolves.toHaveLength(1)
  })
})

// ─── checkSolvency ────────────────────────────────────────────────────────────

describe('checkSolvency', () => {
  it('returns bigint totals keyed by reason', async () => {
    const { totalLedger, byReason } = await checkSolvency()
    expect(typeof totalLedger).toBe('bigint')
    for (const v of Object.values(byReason)) {
      expect(typeof v).toBe('bigint')
    }
  })

  it('balanced double-entry post leaves totalLedger unchanged', async () => {
    const before = (await checkSolvency()).totalLedger

    const user = await createUser(nextTid())
    const houseId = await getHouseUserId()
    const uid = user.id
    const amount = 77_777n

    await post([
      { user_id: uid, amount_uatom: amount, reason: 'deposit', idempotency_key: `solv-${uid}` },
      { user_id: houseId, amount_uatom: -amount, reason: 'deposit', idempotency_key: `solv-${uid}-h` },
    ])

    const after = (await checkSolvency()).totalLedger
    // +amount and -amount net to 0 → totalLedger unchanged
    expect(after - before).toBe(0n)
  })
})

describe('formatAtom', () => {
  it('formats exactly, trimming trailing zeros', () => {
    expect(formatAtom(0n)).toBe('0')
    expect(formatAtom(1_500_000n)).toBe('1.5')
    expect(formatAtom(1_000n)).toBe('0.001')
    expect(formatAtom('9007199254740993000001')).toBe('9007199254740993.000001')
    expect(formatAtom(-2_500n)).toBe('-0.0025')
  })
})
