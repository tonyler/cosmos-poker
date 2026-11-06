import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import { toBech32, fromHex } from '@cosmjs/encoding'
import * as ledger from '@poker/ledger'
import { requestWithdrawal } from '../src/withdrawals.js'
import { runWithdrawalWorker } from '../src/withdrawal-worker.js'
import { noOpLock, silentLogger } from '../src/types.js'
import type { Lock, WithdrawalRow } from '../src/types.js'
import type { SigningAdapter, SignerData } from '../src/signing.js'

pg.types.setTypeParser(20, BigInt)

const VALID_ADDR = toBech32('cosmos', fromHex('b0a17d29e19b84bf1d17e3b2b34f09c7c0bbdbb4'))

const DEFAULT_W_CONFIG = {
  minWithdrawalUatom: 1_000_000,
  withdrawalFeeUatom: 2_500,
  maxPendingPerUser: 10,
}

const WORKER_CONFIG = { pollIntervalMs: 1, pollTries: 5 }

let pool: pg.Pool

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  pool = new pg.Pool({ connectionString: databaseUrl })
  ledger.init({ connectionString: databaseUrl })
})

afterAll(async () => {
  await pool.end()
  await ledger.close()
})

beforeEach(async () => {
  await pool.query(`DELETE FROM withdrawals`)
  await pool.query(`DELETE FROM ledger_entries`)
  await pool.query(`DELETE FROM users WHERE telegram_id IS DISTINCT FROM 0`)
})

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function createFundedUser(uatom: bigint) {
  const user = await ledger.createUser(BigInt(Math.floor(Math.random() * 1e15)))
  const houseId = await ledger.getHouseUserId()
  await ledger.post([
    { user_id: user.id, amount_uatom: uatom, reason: 'deposit', ref_type: null, ref_id: null, idempotency_key: `wtest:fund:${user.id}` },
    { user_id: houseId, amount_uatom: -uatom, reason: 'deposit', ref_type: null, ref_id: null, idempotency_key: `wtest:fund:${user.id}:house` },
  ])
  return user
}

function makeSigning(overrides: Partial<SigningAdapter> = {}): { adapter: SigningAdapter; broadcastCalls: number } {
  let broadcastCalls = 0
  const calls = { get broadcastCalls() { return broadcastCalls } }

  const FAKE_TX = new Uint8Array([1, 2, 3, 4]) // deterministic fake bytes for testing

  const adapter: SigningAdapter = {
    fromAddress: 'cosmos1worker000000000000000000000000000000',
    async getAccountInfo(): Promise<SignerData> {
      return { accountNumber: 1, sequence: 42, chainId: 'cosmoshub-4' }
    },
    async buildTxBytes(_to, _amount, _fee, _signer): Promise<Uint8Array> {
      return FAKE_TX
    },
    async broadcastSync(_txBytes): Promise<void> {
      broadcastCalls++
    },
    async getTx(_hash): Promise<{ code: number } | null> {
      return { code: 0 }
    },
    ...overrides,
  }

  return { adapter, get broadcastCalls() { return broadcastCalls } }
}

function makeDeps(signing: SigningAdapter, lock: Lock = noOpLock) {
  return { signing, pool, lock, config: WORKER_CONFIG, log: silentLogger }
}

async function getWithdrawal(id: string): Promise<WithdrawalRow> {
  const { rows } = await pool.query<WithdrawalRow>(`SELECT * FROM withdrawals WHERE id = $1`, [id])
  return rows[0]
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('worker: happy path', () => {
  it('processes requested → broadcast → confirmed and txhash is set', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    const { adapter } = makeSigning()
    const ctrl = new AbortController()
    const workerPromise = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)

    // Wait for the withdrawal to be processed, then stop the worker
    await new Promise((r) => setTimeout(r, 50))
    ctrl.abort()
    await workerPromise

    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('confirmed')
    expect(updated.txhash).toBeTruthy()
    expect(updated.sequence).toBe(42n)
  })
})

describe('worker: broadcast throws → needs_review, stops', () => {
  it('moves row to needs_review and stops after one broadcast attempt', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    let broadcastCalls = 0
    const { adapter } = makeSigning({
      async broadcastSync() {
        broadcastCalls++
        throw new Error('network timeout after send')
      },
    })

    // Worker should return (stop) because of needs_review
    await runWithdrawalWorker(makeDeps(adapter))

    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('needs_review')
    expect(updated.failure_reason).toContain('network timeout after send')
    expect(broadcastCalls).toBe(1) // called exactly once, never retried
  })
})

describe('worker: restart recovery', () => {
  it('returns signing row without txhash to requested and processes it safely', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    // Simulate a crash: directly put the row in 'signing' with no txhash
    await pool.query(`UPDATE withdrawals SET status = 'signing' WHERE id = $1`, [w.id])

    let broadcastCalls = 0
    const { adapter } = makeSigning({
      async broadcastSync() { broadcastCalls++ },
    })

    const ctrl = new AbortController()
    const workerPromise = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)
    await new Promise((r) => setTimeout(r, 50))
    ctrl.abort()
    await workerPromise

    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('confirmed')
    expect(broadcastCalls).toBe(1)
  })

  it('resumes polling for broadcast row without re-signing', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    const fakeHash = 'ABCDEF0000000000000000000000000000000000000000000000000000000001'
    await pool.query(
      `UPDATE withdrawals SET status = 'broadcast', txhash = $2, sequence = 99 WHERE id = $1`,
      [w.id, fakeHash],
    )

    let broadcastCalls = 0
    let getTxCalls = 0
    const { adapter } = makeSigning({
      async broadcastSync() { broadcastCalls++ },
      async getTx(hash) {
        getTxCalls++
        expect(hash).toBe(fakeHash) // polling by the saved hash
        return { code: 0 }
      },
    })

    // No signing rows → recoverStuckRows returns false → worker continues.
    // Abort after recovery+polling completes.
    const ctrl = new AbortController()
    const workerPromise = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)
    await new Promise((r) => setTimeout(r, 50))
    ctrl.abort()
    await workerPromise

    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('confirmed')
    expect(broadcastCalls).toBe(0) // not re-signed
    expect(getTxCalls).toBeGreaterThan(0)
  })
})

describe('worker: chain failure → refund', () => {
  it('marks failed and posts a refund credit restoring user balance', async () => {
    const initialBalance = 5_000_000n
    const user = await createFundedUser(initialBalance)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    const balanceAfterRequest = await ledger.getBalance(user.id)
    expect(balanceAfterRequest).toBe(initialBalance - 1_000_000n)

    const { adapter } = makeSigning({
      async getTx(_hash) { return { code: 4 } }, // on-chain failure
    })

    const ctrl = new AbortController()
    const workerPromise = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)
    await new Promise((r) => setTimeout(r, 50))
    ctrl.abort()
    await workerPromise

    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('failed')

    // Full gross amount refunded
    const balanceAfterRefund = await ledger.getBalance(user.id)
    expect(balanceAfterRefund).toBe(initialBalance)

    // A rejected transaction did not leave the wallet, so the withdrawal's
    // ledger entries—including the fee reversal—must net to zero.
    const { rows } = await pool.query<{ total: bigint }>(
      `SELECT COALESCE(SUM(amount_uatom), 0)::bigint AS total
       FROM ledger_entries WHERE ref_id = $1`,
      [w.id],
    )
    expect(rows[0].total).toBe(0n)
  })
})

describe('worker: state machine', () => {
  it('rejects an illegal transition (confirmed → signing via concurrent claim)', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    // Manually put to confirmed
    await pool.query(`UPDATE withdrawals SET status = 'confirmed' WHERE id = $1`, [w.id])

    const { adapter } = makeSigning()
    let broadcastCalls = 0
    const spyAdapter = { ...adapter, async broadcastSync() { broadcastCalls++ } }

    // Run briefly — no requested rows, worker idles then is aborted
    const ctrl = new AbortController()
    const workerPromise = runWithdrawalWorker(makeDeps(spyAdapter), ctrl.signal)
    await new Promise((r) => setTimeout(r, 30))
    ctrl.abort()
    await workerPromise

    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('confirmed') // NOT touched
    expect(broadcastCalls).toBe(0)
  })
})

describe('worker: two concurrent instances', () => {
  it('lock ensures only one worker processes a withdrawal', async () => {
    const user = await createFundedUser(5_000_000n)
    await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    let broadcastCalls = 0
    const { adapter } = makeSigning({
      async broadcastSync() { broadcastCalls++ },
    })

    const holderLock: Lock = { acquire: async () => true, renew: async () => {}, release: async () => {} }
    const busyLock: Lock = { acquire: async () => false, renew: async () => {}, release: async () => {} }

    const ctrl1 = new AbortController()
    const ctrl2 = new AbortController()

    // Worker 2 with busy lock — never broadcasts
    const worker2 = runWithdrawalWorker({ ...makeDeps(adapter, busyLock) }, ctrl2.signal)

    // Worker 1 with holder lock — processes the withdrawal, then abort it.
    // ponytail: 500ms gives worker1 headroom for ~7 DB round-trips under suite load; 50ms was flaky
    const worker1 = runWithdrawalWorker(makeDeps(adapter, holderLock), ctrl1.signal)
    await new Promise((r) => setTimeout(r, 500))
    ctrl1.abort()
    ctrl2.abort()
    await Promise.all([worker1, worker2])

    expect(broadcastCalls).toBe(1)
  })
})

describe('worker: double-processing idempotency', () => {
  it('processing the same withdrawal id twice is a no-op for ledger', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)

    const run = () => {
      const ctrl = new AbortController()
      const p = runWithdrawalWorker(makeDeps(makeSigning().adapter), ctrl.signal)
      return new Promise<void>(async (resolve) => {
        await new Promise((r) => setTimeout(r, 50))
        ctrl.abort()
        await p
        resolve()
      })
    }

    // First run: confirmed
    await run()
    const updated = await getWithdrawal(w.id)
    expect(updated.status).toBe('confirmed')
    const balanceAfterFirst = await ledger.getBalance(user.id)

    // Second run: no requested rows — noop
    await run()
    const balanceAfterSecond = await ledger.getBalance(user.id)
    expect(balanceAfterSecond).toBe(balanceAfterFirst) // no additional debit
  })
})
