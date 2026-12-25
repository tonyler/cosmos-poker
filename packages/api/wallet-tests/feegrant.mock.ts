import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { toBech32 } from '@cosmjs/encoding'
import Fastify from 'fastify'
import type { Pool } from 'pg'
import * as sng from '@poker/sng'
import {
  buildAllowedSendAllowance,
  buildFeegrantMessages,
  ensureEscrowGrant,
  isStrictEscrowSendAllowance,
  isStrictPlayerSendAllowance,
  MSG_GRANT_ALLOWANCE_TYPE_URL,
  MSG_REVOKE_ALLOWANCE_TYPE_URL,
  MSG_SEND_TYPE_URL,
  validateGrantTarget,
  walletPolicy,
  type FeegrantAdapter,
  type FeegrantAllowance,
} from '@poker/chain'
import { issueTicket, cancelTicket } from '../src/wallet.js'
import { processFeegrants, walletTick } from '../src/wallet-worker.js'
import { loadConfig as loadApiConfig } from '../src/config.js'
import { healthRoutes } from '../src/routes/health.js'
import { sngRoutes } from '../src/routes/sng.js'
import { chessRoutes } from '../src/routes/chess.js'
import { walletRoutes } from '../src/routes/wallet.js'

const require = createRequire(import.meta.url)
const types = createRequire(new URL('../../chain/package.json', import.meta.url))
const { AllowedMsgAllowance, BasicAllowance } = types('cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js')
const pgMod = process.env.TEST_PG_URL ? (await import('pg')).default : null
const pgPool = pgMod ? new pgMod.Pool({ connectionString: process.env.TEST_PG_URL }) : null
const { PGlite } = process.env.TEST_PG_URL ? { PGlite: null } : require(process.env.WALLET_MOCK_MODULE || '@electric-sql/pglite')
const db = pgPool
  ? { exec: (sql: string) => pgPool.query(sql), close: () => pgPool.end() }
  : new PGlite()
const query = pgPool
  ? async (sql: string, args: unknown[] = []) => {
      const r = await pgPool.query(sql, args)
      return { rows: r.rows, rowCount: r.rowCount ?? r.rows.length }
    }
  : async (sql: string, args: unknown[] = []) => {
      const r = await db.query(sql, args)
      return { rows: r.rows, rowCount: r.rows.length || r.affectedRows }
    }
const pool = (pgPool ?? { query, connect: async () => ({ query, release() {} }) }) as unknown as Pool

vi.mock('@poker/ledger', async () => {
  const actual = await vi.importActual<typeof import('@poker/ledger')>('@poker/ledger')
  return { ...actual, ping: async () => {} }
})
vi.mock('@poker/auth', async () => {
  const actual = await vi.importActual<typeof import('@poker/auth')>('@poker/auth')
  return { ...actual, pingRedis: async () => {} }
})
vi.mock('../src/plugins/auth.js', () => ({
  authenticate: async (req: any) => {
    req.user = { id: ids[1] }
  },
  optionalAuthenticate: async () => {},
  authedRateLimitKey: () => 'mock',
}))

const addr = (i: number) => toBech32('cosmos', new Uint8Array(20).fill(i))
const net = {
  CHAIN_ID: 'cosmoshub-4',
  DENOM: 'uatom',
  BECH32_PREFIX: 'cosmos',
  DEPOSIT_ADDRESS: addr(50),
  RPC_URL: 'https://mock.invalid',
}
const policy = walletPolicy(
  {
    WALLET_ESCROW_ENABLED: 'true',
    WALLET_ESCROW_ADDRESS: addr(51),
    WALLET_FEE_GRANTER: addr(52),
    WALLET_GAS_FEE: '5000',
    WALLET_START_HEIGHT: '100',
    WALLET_FEE_MIN_TXS: '4',
    WALLET_FEE_WARN_TXS: '8',
    WALLET_GRANT_MAX_PER_HOUR: '2',
    WALLET_GRANT_MAX_PER_DAY: '4',
    WALLET_GRANT_GLOBAL_PER_HOUR: '10',
  },
  net,
)!

const ids: string[] = []

beforeAll(async () => {
  if (pgPool) {
    await pgPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  }
  const dir = new URL('../../../migrations/', import.meta.url)
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(name, dir), 'utf8'))
  }
  for (let i = 1; i <= 5; i++) {
    ids[i] = (
      await query('INSERT INTO users(wallet_address,memo_code) VALUES ($1,$2) RETURNING id', [
        addr(i),
        'FGUSER' + i,
      ])
    ).rows[0].id
  }
  await query(
    `INSERT INTO wallet_cursor(chain_id,denom,address,sponsor,confirmations,start_height,gas,gas_fee,height,healthy_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,120,now())`,
    [
      policy.chainId,
      policy.denom,
      policy.address,
      policy.sponsor,
      policy.confirmations,
      policy.startHeight,
      policy.gas,
      policy.gasFee,
    ],
  )
})

afterAll(async () => {
  await db.close()
})

it('enforces strict MsgSend-only bounds for sponsor->escrow and sponsor->player grants', () => {
  const now = 1_700_000_000n
  // Self-grant forbidden
  expect(() =>
    validateGrantTarget(policy, { grantee: policy.sponsor, replaceExisting: false }, now),
  ).toThrow(/itself/i)
  // Invalid bech32 forbidden
  expect(() =>
    validateGrantTarget(policy, { grantee: 'not-a-wallet', replaceExisting: false }, now),
  ).toThrow(/invalid/i)
  // Player unlimited or over-cap or long-TTL forbidden
  expect(() =>
    validateGrantTarget(policy, { grantee: addr(1), expiresAtSec: now + 600n, replaceExisting: false }, now),
  ).toThrow(/capped/i)
  expect(() =>
    validateGrantTarget(
      policy,
      { grantee: addr(1), spendLimitUatom: 5001n, expiresAtSec: now + 600n, replaceExisting: false },
      now,
    ),
  ).toThrow(/capped/i)
  expect(() =>
    validateGrantTarget(
      policy,
      { grantee: addr(1), spendLimitUatom: 5000n, expiresAtSec: now + 3600n, replaceExisting: false },
      now,
    ),
  ).toThrow(/short future/i)

  // Valid player grant builds AllowedMsgAllowance with ONLY MsgSend
  const msgs = buildFeegrantMessages(
    policy,
    { grantee: addr(1), spendLimitUatom: 5000n, expiresAtSec: now + 900n, replaceExisting: true },
    now,
  )
  expect(msgs.map((m) => m.typeUrl)).toEqual([MSG_REVOKE_ALLOWANCE_TYPE_URL, MSG_GRANT_ALLOWANCE_TYPE_URL])
  const grantVal = msgs[1].value as { allowance: FeegrantAllowance }
  expect(isStrictPlayerSendAllowance(grantVal.allowance, policy, now, now + 600n)).toBe(true)

  // Allowance with non-MsgSend type is rejected
  const broad = {
    typeUrl: AllowedMsgAllowance.typeUrl,
    value: AllowedMsgAllowance.encode(
      AllowedMsgAllowance.fromPartial({
        allowance: {
          typeUrl: BasicAllowance.typeUrl,
          value: BasicAllowance.encode(
            BasicAllowance.fromPartial({
              spendLimit: [{ denom: 'uatom', amount: '5000' }],
              expiration: { seconds: now + 900n },
            }),
          ).finish(),
        },
        allowedMessages: [MSG_SEND_TYPE_URL, '/cosmos.staking.v1beta1.MsgDelegate'],
      }),
    ).finish(),
  }
  expect(isStrictPlayerSendAllowance(broad, policy, now, now + 600n)).toBe(false)
  expect(isStrictEscrowSendAllowance(broad, policy, now)).toBe(false)
})

it('ensureEscrowGrant bootstraps, replaces stale allowances atomically, skips when active, and fails closed when unfunded', async () => {
  const now = 1_700_000_000n
  let onChainGrant: FeegrantAllowance | null = null
  let balance = 0n
  const calls: Array<{ grantee: string; replaceExisting: boolean }> = []
  const adapter: FeegrantAdapter = {
    granterAddress: policy.sponsor,
    async getAllowance() {
      return onChainGrant
    },
    async getBalance() {
      return balance
    },
    async grantSendAllowance(params) {
      calls.push({ grantee: params.grantee, replaceExisting: params.replaceExisting })
      onChainGrant = buildAllowedSendAllowance(policy, {
        spendLimitUatom: params.spendLimitUatom,
        expiresAtSec: params.expiresAtSec,
      })
      return { txHash: 'A'.repeat(64) }
    },
    async revokeAllowance() {
      onChainGrant = null
      return { txHash: 'B'.repeat(64) }
    },
  }

  // Unfunded sponsor fails closed
  await expect(ensureEscrowGrant(policy, adapter, now)).rejects.toThrow(/balance too low/i)
  expect(calls).toHaveLength(0)

  // Funded sponsor bootstraps fresh AllowedMsgAllowance
  balance = 500_000n
  expect(await ensureEscrowGrant(policy, adapter, now)).toEqual({ status: 'granted', txHash: 'A'.repeat(64) })
  expect(calls).toEqual([{ grantee: policy.address, replaceExisting: false }])

  // Already active -> no-op
  expect(await ensureEscrowGrant(policy, adapter, now)).toEqual({ status: 'already_active' })
  expect(calls).toHaveLength(1)

  // Expired/underfunded allowance -> atomic revoke + grant (replaceExisting: true)
  onChainGrant = buildAllowedSendAllowance(policy, { spendLimitUatom: 1000n, expiresAtSec: now - 10n })
  expect(await ensureEscrowGrant(policy, adapter, now)).toEqual({ status: 'granted', txHash: 'A'.repeat(64) })
  expect(calls[1]).toEqual({ grantee: policy.address, replaceExisting: true })
})

it('queues player feegrants from keyless API, enforces anti-drain caps, rejects escrow/sponsor targets, and fails closed on low reserve', async () => {
  const allowances = new Map<string, FeegrantAllowance>()
  let sponsorBalance = 500_000n
  const grantCalls = vi.fn(async (params: { grantee: string; spendLimitUatom?: bigint; expiresAtSec?: bigint }) => {
    allowances.set(
      params.grantee,
      buildAllowedSendAllowance(policy, {
        spendLimitUatom: params.spendLimitUatom,
        expiresAtSec: params.expiresAtSec,
      }),
    )
    return { txHash: 'C'.repeat(64) }
  })
  const adapter: FeegrantAdapter = {
    granterAddress: policy.sponsor,
    async getAllowance(g) {
      return allowances.get(g) ?? null
    },
    async getBalance() {
      return sponsorBalance
    },
    grantSendAllowance: grantCalls,
    async revokeAllowance(g) {
      allowances.delete(g)
      return { txHash: 'D'.repeat(64) }
    },
  }

  // 1) Keyless API creates a pending ticket + queued wallet_feegrants row
  const table1 = await sng.createSngWithBuyIn(pool, 100_000n, { walletCreator: ids[1], maxPlayers: 2 })
  const t1 = await issueTicket(pool, policy, 'poker', table1.id, ids[1])
  expect(t1.feegrantStatus).toBe('pending')

  // Worker processes queue -> issues capped MsgSend grant to player 1
  const r1 = await processFeegrants(pool, policy, adapter)
  expect(r1).toEqual({ granted: 1, reused: 0, failed: 0, pausedForReserve: false })
  expect(grantCalls).toHaveBeenCalledTimes(1)
  expect(grantCalls.mock.calls[0][0]).toMatchObject({
    grantee: addr(1),
    spendLimitUatom: 5000n,
    replaceExisting: false,
  })

  // Cancel table1 ticket (after grant was already active) -> active row remains counted for anti-drain!
  await cancelTicket(pool, t1.memo, ids[1])

  // 2) Second ticket for same user reuses existing active on-chain grant (0 extra tx!)
  const table2 = await sng.createSngWithBuyIn(pool, 100_000n, { walletCreator: ids[1], maxPlayers: 2 })
  const t2 = await issueTicket(pool, policy, 'poker', table2.id, ids[1])
  const r2 = await processFeegrants(pool, policy, adapter)
  expect(r2).toEqual({ granted: 0, reused: 1, failed: 0, pausedForReserve: false })
  expect(grantCalls).toHaveBeenCalledTimes(1)
  await cancelTicket(pool, t2.memo, ids[1])

  // 3) Third ticket within 1 hour hits per-user/grantee anti-drain rate limit (max=2/hour)!
  const table3 = await sng.createSngWithBuyIn(pool, 100_000n, { walletCreator: ids[1], maxPlayers: 2 })
  await expect(issueTicket(pool, policy, 'poker', table3.id, ids[1])).rejects.toThrow(/rate limit/i)

  // 4) Independent worker defense-in-depth: tampered DB row targeting escrow or over-cap fails cleanly
  const table4 = await sng.createSngWithBuyIn(pool, 100_000n, { walletCreator: ids[2], maxPlayers: 2 })
  const t4 = await issueTicket(pool, policy, 'poker', table4.id, ids[2])
  await query('UPDATE wallet_feegrants SET grantee=$2 WHERE ticket=$1', [t4.memo, policy.address])
  const r4 = await processFeegrants(pool, policy, adapter)
  expect(r4).toEqual({ granted: 0, reused: 0, failed: 1, pausedForReserve: false })
  const { rows: [fg4] } = await query('SELECT status, error FROM wallet_feegrants WHERE ticket=$1', [t4.memo])
  expect(fg4).toEqual({ status: 'failed', error: 'Invalid feegrant target' })
  await cancelTicket(pool, t4.memo, ids[2])

  // 5) Low reserve fails closed: marks pending player grant failed without broadcasting
  const table5 = await sng.createSngWithBuyIn(pool, 100_000n, { walletCreator: ids[3], maxPlayers: 2 })
  const t5 = await issueTicket(pool, policy, 'poker', table5.id, ids[3])
  sponsorBalance = 10_000n // below (obligations + 4) * 5000
  const r5 = await processFeegrants(pool, policy, adapter)
  expect(r5.pausedForReserve).toBe(true)
  expect(r5.granted).toBe(0)
  expect(r5.failed).toBeGreaterThanOrEqual(1)
  const { rows: [fg5] } = await query('SELECT status, error FROM wallet_feegrants WHERE ticket=$1', [t5.memo])
  expect(fg5).toEqual({ status: 'failed', error: 'Sponsor fee reserve low' })
  await cancelTicket(pool, t5.memo, ids[3])
})

it('reports wallet cursor and live fee reserve on /health and removes retired contract /claim endpoints', async () => {
  const rpc = {
    getHeight: async () => 125,
    getIncomingTxs: async () => [],
    getBalanceAt: async () => 0n,
    sponsorReady: async () => true,
    sponsorBudget: async () => ({ ready: true, availableFee: 250_000n }),
  }
  const signer = {
    fromAddress: policy.address,
    getAccountInfo: async () => ({ chainId: policy.chainId, height: 125, sequence: 0, accountNumber: 1 }),
    buildTxBytes: vi.fn(),
    broadcastSync: vi.fn(),
    getTx: vi.fn(),
    getSequenceAt: vi.fn(),
  }
  // Simulate a prior transient pause alert and verify a healthy tick resolves it automatically.
  await query(`INSERT INTO alerts(reason,detail) VALUES ('wallet_worker_paused','{}')`)
  await walletTick(pool, policy, rpc, signer)

  const app = Fastify()
  await app.register(healthRoutes, { pool, wallet: policy })
  await app.register(sngRoutes, { pool, depositAddress: net.DEPOSIT_ADDRESS, wallet: policy })
  await app.register(chessRoutes, { pool, wallet: policy })
  await app.register(walletRoutes, { pool })
  try {
    const health = await app.inject('/health')
    expect(health.statusCode).toBe(200)
    const body = health.json()
    expect(body.ok).toBe(true)
    expect(body.watcher).toBeNull()
    expect(body.wallet).toMatchObject({
      enabled: true,
      ready: true,
      cursor: {
        chainId: 'cosmoshub-4',
        address: policy.address,
        sponsor: policy.sponsor,
        startHeight: 100,
      },
      feeReserve: {
        availableUatom: '250000',
        remainingTxs: '50',
        lowWarning: false,
        reserveExhausted: false,
        workerPaused: false,
      },
    })

    // Retired smart-contract /claim endpoints no longer exist (404)
    const uuid = '00000000-0000-4000-8000-000000000001'
    expect((await app.inject(`/api/sngs/${uuid}/claim`)).statusCode).toBe(404)
    expect((await app.inject(`/api/chess/${uuid}/claim`)).statusCode).toBe(404)
  } finally {
    await app.close()
  }
})

it('blocks FAUCET_URL on cosmoshub-4 and rejects retired ESCROW_CONTRACT in API config', () => {
  const baseEnv = {
    DATABASE_URL: 'postgres://localhost/test',
    REDIS_URL: 'redis://localhost',
    DEPOSIT_ADDRESS: addr(50),
    CHAIN_ID: 'cosmoshub-4',
  }
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('process.exit(1)')
  })
  try {
    expect(() => loadApiConfig({ ...baseEnv, FAUCET_URL: 'https://faucet.example.com' })).toThrow('process.exit(1)')
    expect(() => loadApiConfig({ ...baseEnv, ESCROW_CONTRACT: 'cosmos1contract' })).toThrow('process.exit(1)')
    // Clean mainnet config succeeds
    const ok = loadApiConfig(baseEnv)
    expect(ok.CHAIN_ID).toBe('cosmoshub-4')
  } finally {
    exit.mockRestore()
  }
})

it('ecosystem.config.cjs isolates WALLET_SIGNER_MNEMONIC and WALLET_SPONSOR_MNEMONIC to poker-wallet-worker only', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'meow-eco-test-'))
  const ecoPath = path.resolve(import.meta.dirname, '../../../ecosystem.config.cjs')
  const mainEnvPath = path.join(dir, '.env')
  const workerEnvPath = path.join(dir, '.env.wallet-worker')
  const prevEnvFile = process.env.ENV_FILE
  const prevWorkerFile = process.env.WALLET_WORKER_ENV_FILE
  const prevSigner = process.env.WALLET_SIGNER_MNEMONIC
  const prevSponsor = process.env.WALLET_SPONSOR_MNEMONIC

  try {
    // Even if decoy secrets are leaked into shell or main .env, API & Gateway MUST NOT receive them.
    writeFileSync(
      mainEnvPath,
      [
        'NODE_ENV=production',
        'DATABASE_URL=postgres://localhost/test',
        'REDIS_URL=redis://localhost',
        'WALLET_ESCROW_ENABLED=true',
        'FREE_BOTS_ENABLED=true',
        'WITHDRAWAL_MNEMONIC=decoy-legacy-secret',
        'WALLET_SIGNER_MNEMONIC=decoy-leaked-in-main-env',
      ].join('\n'),
    )
    writeFileSync(
      workerEnvPath,
      [
        'WALLET_ESCROW_ADDRESS=' + policy.address,
        'WALLET_FEE_GRANTER=' + policy.sponsor,
        'WALLET_SIGNER_MNEMONIC=isolated-escrow-test-placeholder',
        'WALLET_SPONSOR_MNEMONIC=isolated-sponsor-test-placeholder',
      ].join('\n'),
    )

    process.env.ENV_FILE = mainEnvPath
    process.env.WALLET_WORKER_ENV_FILE = workerEnvPath
    process.env.WALLET_SIGNER_MNEMONIC = 'decoy-shell-signer'
    process.env.WALLET_SPONSOR_MNEMONIC = 'decoy-shell-sponsor'

    delete require.cache[ecoPath]
    const eco = require(ecoPath) as { apps: Array<{ name: string; env: Record<string, string | undefined> }> }
    const names = eco.apps.map((a) => a.name)

    // Legacy watcher and withdrawal worker must NOT run when WALLET_ESCROW_ENABLED=true
    expect(names).toContain('poker-api')
    expect(names).toContain('poker-gateway')
    expect(names).toContain('poker-wallet-worker')
    expect(names).not.toContain('poker-watcher')
    expect(names).not.toContain('poker-withdrawal-worker')

    for (const procName of ['poker-api', 'poker-gateway', 'poker-free-bots']) {
      const app = eco.apps.find((a) => a.name === procName)!
      expect(app.env.WALLET_SIGNER_MNEMONIC).toBeUndefined()
      expect(app.env.WALLET_SPONSOR_MNEMONIC).toBeUndefined()
      expect(app.env.WITHDRAWAL_MNEMONIC).toBeUndefined()
      expect(app.env.WITHDRAWALS_ENABLED).toBe('false')
    }

    const worker = eco.apps.find((a) => a.name === 'poker-wallet-worker')!
    expect(worker.env.WALLET_SIGNER_MNEMONIC).toBe('isolated-escrow-test-placeholder')
    expect(worker.env.WALLET_SPONSOR_MNEMONIC).toBe('isolated-sponsor-test-placeholder')
    expect(worker.env.WALLET_ESCROW_ADDRESS).toBe(policy.address)
    expect(worker.env.WALLET_FEE_GRANTER).toBe(policy.sponsor)
  } finally {
    delete require.cache[ecoPath]
    if (prevEnvFile === undefined) delete process.env.ENV_FILE
    else process.env.ENV_FILE = prevEnvFile
    if (prevWorkerFile === undefined) delete process.env.WALLET_WORKER_ENV_FILE
    else process.env.WALLET_WORKER_ENV_FILE = prevWorkerFile
    if (prevSigner === undefined) delete process.env.WALLET_SIGNER_MNEMONIC
    else process.env.WALLET_SIGNER_MNEMONIC = prevSigner
    if (prevSponsor === undefined) delete process.env.WALLET_SPONSOR_MNEMONIC
    else process.env.WALLET_SPONSOR_MNEMONIC = prevSponsor
    rmSync(dir, { recursive: true, force: true })
  }
})
