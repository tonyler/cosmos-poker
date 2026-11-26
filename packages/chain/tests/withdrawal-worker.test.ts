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
      return { accountNumber: 1, sequence: 42, chainId: 'cosmoshub-4', height: 1000 }
    },
    async buildTxBytes(_to, _amount, _fee, _signer, _timeoutHeight): Promise<Uint8Array> {
      return FAKE_TX
    },
    async broadcastSync(_txBytes): Promise<void> {
      broadcastCalls++
    },
    async getTx(_hash): Promise<{ code: number } | null> {
      return { code: 0 }
    },
    async getSequenceAt(_height): Promise<number> {
      return 42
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

/** Run the worker until `done` holds (or 2 s pass), then stop it. */
async function runUntil(adapter: SigningAdapter, done: () => Promise<boolean>) {
  const ctrl = new AbortController()
  const worker = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)
  for (let i = 0; i < 200 && !(await done()); i++) await new Promise((r) => setTimeout(r, 10))
  ctrl.abort()
  await worker
}

/** A chain whose height moves on by `step` blocks every time it is read. */
function movingChain(step = 20, sequence = () => 42) {
  let height = 1000
  return async (): Promise<SignerData> => {
    const h = height
    height += step
    return { accountNumber: 1, sequence: sequence(), chainId: 'cosmoshub-4', height: h }
  }
}

const statusIs = (id: string, status: string) => async () => (await getWithdrawal(id)).status === status

describe('worker: every signed tx expires', () => {
  it('signs with an expiry 100 blocks ahead and stores it before broadcast', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    const seen: bigint[] = []
    let storedAtBroadcast: unknown
    const { adapter } = makeSigning({
      async buildTxBytes(_to, _amount, _fee, _signer, timeoutHeight) {
        seen.push(timeoutHeight)
        return new Uint8Array([9, 9])
      },
      async broadcastSync() { storedAtBroadcast = (await getWithdrawal(w.id)).timeout_height },
    })
    await runUntil(adapter, statusIs(w.id, 'confirmed'))
    expect(seen).toEqual([1100n])
    expect(storedAtBroadcast).toBe(1100n)
  })

  it('an unclear broadcast does not stop the worker: the chain settles it', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    let broadcastCalls = 0
    const { adapter } = makeSigning({
      async broadcastSync() {
        broadcastCalls++
        throw new Error('network timeout after send')
      },
    })
    await runUntil(adapter, statusIs(w.id, 'confirmed'))
    expect((await getWithdrawal(w.id)).status).toBe('confirmed') // it had landed
    expect(broadcastCalls).toBe(1) // never re-sent
  })

  it('a dropped tx is refunded once the chain is past its expiry, and the queue moves on', async () => {
    const user = await createFundedUser(5_000_000n)
    const dropped = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    const next = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG, crypto.randomUUID())
    const hashes: string[] = []
    let n = 0
    const { adapter } = makeSigning({
      getAccountInfo: movingChain(),
      async buildTxBytes() { return new Uint8Array([++n]) },
      async broadcastSync(bytes) { hashes.push(String(bytes[0])) },
      // The first tx never makes it into a block; the second does.
      async getTx() { return hashes.length >= 2 ? { code: 0 } : null },
    })
    await runUntil(adapter, statusIs(next.id, 'confirmed'))

    const first = await getWithdrawal(dropped.id)
    expect(first.status).toBe('failed')
    expect(first.failure_reason).toContain('expired')
    expect((await getWithdrawal(next.id)).status).toBe('confirmed')
    // Only the confirmed withdrawal left the balance.
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
  })

  it('never refunds while the chain is still before the expiry', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    const { adapter } = makeSigning({ getAccountInfo: movingChain(0), async getTx() { return null } })
    await runUntil(adapter, async () => false)
    expect((await getWithdrawal(w.id)).status).toBe('broadcast')
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
  })

  it('never refunds when the node cannot answer', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    const { adapter } = makeSigning({
      getAccountInfo: movingChain(),
      async getTx() { throw new Error('RPC down') },
    })
    await runUntil(adapter, async () => false)
    expect((await getWithdrawal(w.id)).status).toBe('broadcast')
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
  })

  it('a used sequence with no tx found goes to a person, not a refund', async () => {
    await pool.query(`DELETE FROM alerts`)
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    let signed = false
    const { adapter } = makeSigning({
      // The sequence moves on once signed: some tx with it was included.
      getAccountInfo: movingChain(20, () => (signed ? 43 : 42)),
      getSequenceAt: async () => (signed ? 43 : 42),
      async broadcastSync() { signed = true },
      async getTx() { return null }, // e.g. a node without a tx index
    })
    await runUntil(adapter, statusIs(w.id, 'needs_review'))
    expect((await getWithdrawal(w.id)).failure_reason).toContain('sequence used')
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
    const { rows } = await pool.query(`SELECT detail FROM alerts`)
    expect(rows).toHaveLength(1)
  })

  it('after a crash mid-send, a signed row with an expiry is settled by the chain', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    await pool.query(
      `UPDATE withdrawals SET status = 'signing', txhash = 'CRASHED01', sequence = 42, timeout_height = 1100 WHERE id = $1`,
      [w.id],
    )
    let broadcastCalls = 0
    const { adapter } = makeSigning({
      getAccountInfo: movingChain(),
      async broadcastSync() { broadcastCalls++ },
      async getTx() { return null }, // it never went out
    })
    await runUntil(adapter, statusIs(w.id, 'failed'))
    expect((await getWithdrawal(w.id)).status).toBe('failed')
    expect(broadcastCalls).toBe(0) // never re-signed
    expect(await ledger.getBalance(user.id)).toBe(5_000_000n)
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

describe('worker: refund decisions read one committed height', () => {
  it('a sequence read that the node cannot pin to the asked height never refunds', async () => {
    const user = await createFundedUser(5_000_000n)
    const w = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
    const asked: number[] = []
    const { adapter } = makeSigning({
      getAccountInfo: movingChain(),
      async getTx() { return null },
      async getSequenceAt(height) { asked.push(height); throw new Error(`Asked for height ${height}, got ${height - 3}`) },
    })
    await runUntil(adapter, async () => asked.length >= 2)
    expect((await getWithdrawal(w.id)).status).toBe('broadcast')
    expect(await ledger.getBalance(user.id)).toBe(4_000_000n)
    // Every height asked is past the expiry (1100) plus the margin.
    expect(asked.every((h) => h > 1105)).toBe(true)
  })
})
