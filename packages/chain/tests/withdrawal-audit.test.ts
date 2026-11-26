// Written by the Poker Debugger to break the withdrawal worker: each test here
// reproduced a real-money failure before the fix in this file's pull request.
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


const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function until(predicate: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return
    await pause(5)
  }
  throw new Error('audit condition not reached')
}

it('a standby startup cannot make an in-flight withdrawal pay twice', async () => {
  const user = await createFundedUser(5_000_000n)
  const row = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
  const payments: number[] = []
  const a = new AbortController()
  const b = new AbortController()
  let owner: string | null = null
  let sawStandbyAcquire!: () => void
  const standbyAcquire = new Promise<void>(resolve => { sawStandbyAcquire = resolve })
  const lockFor = (id: string): Lock => ({
    async acquire() {
      if (id === 'standby') sawStandbyAcquire()
      if (owner !== null) return false
      owner = id
      return true
    },
    async renew() { if (owner !== id) throw new Error('lease lost') },
    async release() { if (owner === id) owner = null },
  })
  let enterSigning!: () => void
  const signingStarted = new Promise<void>(resolve => { enterSigning = resolve })
  let finishSigning!: () => void
  const signingPaused = new Promise<void>(resolve => { finishSigning = resolve })
  const signer = (wait: boolean) => makeSigning({
    async getAccountInfo() {
      return { accountNumber: 1, sequence: 42 + payments.length, chainId: 'mock-chain', height: 1000 }
    },
    async buildTxBytes(_to, _amount, _fee, data) {
      if (wait) {
        enterSigning()
        await signingPaused
      }
      return Uint8Array.of(data.sequence)
    },
    async broadcastSync(bytes) {
      const sequence = bytes[0]
      if (sequence !== 42 + payments.length) throw new Error('sequence rejected')
      payments.push(sequence)
    },
  }).adapter

  const first = runWithdrawalWorker(makeDeps(signer(true), lockFor('active')), a.signal)
    .catch(error => String(error))
  await signingStarted
  const second = runWithdrawalWorker(makeDeps(signer(false), lockFor('standby')), b.signal)
  try {
    await standbyAcquire
    const stateAfterStandby = (await getWithdrawal(row.id)).status
    finishSigning()
    await until(async () => (await getWithdrawal(row.id)).status === 'confirmed')
    const balance = await ledger.getBalance(user.id)
    console.log('standby startup state=%s; accepted mock payments=%s; remaining ledger=%s uatom',
      stateAfterStandby, payments.join(','), String(balance))
    expect(payments).toEqual([42])
  } finally {
    finishSigning()
    a.abort()
    b.abort()
    console.log('first worker result:', (await first) ?? 'completed')
    await second
  }
})

it('settlement requires sequence and expiry height from the same committed block', async () => {
  const user = await createFundedUser(5_000_000n)
  const row = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
  let paid = false
  let lookups = 0
  const { adapter } = makeSigning({
    async getAccountInfo() {
      return { accountNumber: 1, sequence: 42, chainId: 'mock-chain', height: paid ? 1106 : 1000 }
    },
    async broadcastSync() { paid = true },
    async getTx() { lookups++; return null },
    async getSequenceAt() { return paid ? 43 : 42 },
  })
  const ctrl = new AbortController()
  const worker = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)
  try {
    await until(async () => lookups >= 2)
    await pause(20)
    const settled = await getWithdrawal(row.id)
    const balance = await ledger.getBalance(user.id)
    console.log('mock transfer accepted=%s; status=%s; ledger balance=%s uatom; reason=%s',
      paid, settled.status, String(balance), settled.failure_reason)
    expect(balance).toBe(4_000_000n)
  } finally {
    ctrl.abort()
    await worker
  }
})

it('eight concurrent requests across two DB pools cannot exceed the daily limit', async () => {
  const peer = new pg.Pool({ connectionString: inject('databaseUrl') })
  let accepted = 0
  let denied = 0
  try {
    for (let batch = 0; batch < 20; batch++) {
      const user = await createFundedUser(10_000_000n)
      const config = { ...DEFAULT_W_CONFIG, maxPerDay: 1 }
      const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
        requestWithdrawal(i % 2 === 0 ? pool : peer, user.id, 1_000_000n, VALID_ADDR, config),
      ))
      const winners = results.filter(result => result.status === 'fulfilled')
      const blocked = results.filter(result =>
        result.status === 'rejected' && result.reason.code === 'DAILY_LIMIT_REACHED',
      )
      expect(winners).toHaveLength(1)
      expect(blocked).toHaveLength(7)
      expect((await pool.query('SELECT id FROM withdrawals WHERE user_id = $1', [user.id])).rowCount).toBe(1)
      expect(await ledger.getBalance(user.id)).toBe(9_000_000n)
      accepted += winners.length
      denied += blocked.length
    }
    console.log('20 users × 8 concurrent distinct requests: accepted=%s; rejected by daily limit=%s', accepted, denied)
  } finally {
    await peer.end()
  }
})

it('an expired ambiguous transfer marked needs_review stops the queue', async () => {
  const user = await createFundedUser(5_000_000n)
  const first = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
  const next = await requestWithdrawal(pool, user.id, 1_000_000n, VALID_ADDR, DEFAULT_W_CONFIG)
  let sent = 0
  const { adapter } = makeSigning({
    async getAccountInfo() {
      return { accountNumber: 1, sequence: 42 + sent, chainId: 'mock-chain', height: sent ? 1106 : 1000 }
    },
    async buildTxBytes(_to, _amount, _fee, data) {
      return Uint8Array.of(data.sequence)
    },
    async broadcastSync() { sent++ },
    async getTx() { return sent >= 2 ? { code: 0 } : null },
    async getSequenceAt() { return 42 + sent },
  })
  const ctrl = new AbortController()
  const worker = runWithdrawalWorker(makeDeps(adapter), ctrl.signal)
  const previousExitCode = process.exitCode
  try {
    await until(async () => (await getWithdrawal(first.id)).status === 'needs_review')
    await pause(50)
    const nextStatus = (await getWithdrawal(next.id)).status
    console.log('first=needs_review; second=%s; mock broadcasts=%s', nextStatus, sent)
    expect(nextStatus).toBe('requested')
  } finally {
    ctrl.abort()
    await worker
    process.exitCode = previousExitCode
  }
})
