import { beforeAll, afterAll, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { toBech32 } from '@cosmjs/encoding'
import type { Pool } from 'pg'
import * as sng from '@poker/sng'
import * as chess from '@poker/chess-match'
import { balanced, inspectReceipt, walletTotals, walletPolicy, type TxData } from '@poker/chain'
import { checkPot } from '@poker/ledger'
import { paymentOutcome, recoverPayment, sendNextPayment } from '../../chain/src/wallet-payments.js'
import { expireWalletGames, ingestWalletTx, issueTicket, walletReady } from '../src/wallet.js'
import { isTransientRpcError, walletTick } from '../src/wallet-worker.js'
import { walletRoutes } from '../src/routes/wallet.js'
import Fastify from 'fastify'
import { sngRoutes } from '../src/routes/sng.js'
import { chessRoutes } from '../src/routes/chess.js'

const require = createRequire(import.meta.url)
const types = createRequire(new URL('../../chain/package.json', import.meta.url))
const { TxRaw, TxBody, AuthInfo } = types('cosmjs-types/cosmos/tx/v1beta1/tx.js')
const { MsgSend } = types('cosmjs-types/cosmos/bank/v1beta1/tx.js')
const { PGlite } = process.env.TEST_PG_URL ? { PGlite: null } : require(process.env.WALLET_MOCK_MODULE || '@electric-sql/pglite')
const pgMod = process.env.TEST_PG_URL ? (await import('pg')).default : null
const pgPool = pgMod ? new pgMod.Pool({ connectionString: process.env.TEST_PG_URL }) : null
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
const addr = (i: number) => toBech32('cosmos', new Uint8Array(20).fill(i))
const net = {
  CHAIN_ID: 'mock',
  DENOM: 'uatom',
  BECH32_PREFIX: 'cosmos',
  DEPOSIT_ADDRESS: addr(10),
  RPC_URL: 'https://mock.invalid',
}
const env = {
  WALLET_ESCROW_ENABLED: 'true',
  WALLET_ESCROW_ADDRESS: addr(11),
  WALLET_FEE_GRANTER: addr(12),
  WALLET_GAS_FEE: '2500',
  WALLET_START_HEIGHT: '1',
}
const p = walletPolicy(env, net)!
const ids: string[] = []
let hashCounter = 0
const hash = () => (++hashCounter).toString(16).padStart(64, '0').toUpperCase()
const tx = (memo: string, i: number, amount = '101', denom = 'uatom'): TxData => ({
  hash: hash(),
  code: 0,
  memo,
  height: 98,
  messages: [
    {
      typeUrl: '/cosmos.bank.v1beta1.MsgSend',
      fromAddress: addr(i),
      toAddress: p.address,
      amount: [{ amount, denom }],
    },
  ],
  transfers: [{ sender: addr(i), recipient: p.address, amount: amount + denom }],
})
const ticket = (game: 'poker' | 'chess', id: string, i: number) => issueTicket(pool, p, game, id, ids[i])
const fund = async (game: 'poker' | 'chess', id: string, i: number) => {
  const t = await ticket(game, id, i)
  const receipt = tx(t.memo, i, t.amountUatom)
  await ingestWalletTx(pool, p, receipt, 100)
  await ingestWalletTx(pool, p, receipt, 100)
  return receipt
}
const poker = async (n = 2) =>
  (await sng.createSngWithBuyIn(pool, 101n, { walletCreator: ids[1], maxPlayers: n })).id
const match = async () =>
  (
    await chess.createMatch(pool, ids[1], 101n, { initialTimeMs: 60000, incrementMs: 0 }, false, {
      walletEscrow: true,
    })
  ).id
const payouts = async (id: string) =>
  (
    await query(
      `SELECT t.user_id,p.kind,p.amount::text FROM wallet_payments p
  JOIN wallet_tickets t ON t.memo=p.ticket WHERE COALESCE(t.sng_id,t.chess_id)=$1 ORDER BY t.sender,p.id`,
      [id],
    )
  ).rows
const count = async (table: string) => (await query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n
const rpc = {
  getHeight: async () => 100,
  getIncomingTxs: async () => [],
  getBalanceAt: async () => 0n,
  sponsorReady: async () => true,
}
const signer = {
  fromAddress: p.address,
  getAccountInfo: async () => ({ chainId: p.chainId, height: 100, sequence: 9, accountNumber: 1 }),
  getTx: vi.fn(),
  getSequenceAt: vi.fn(),
  broadcastSync: vi.fn(),
  buildTxBytes: vi.fn(),
}
function bytes(to: string, amount: bigint, sponsor = p.sponsor, sequence = 9n, timeoutHeight = 130n) {
  const value = MsgSend.encode(
    MsgSend.fromPartial({
      fromAddress: p.address,
      toAddress: to,
      amount: [{ denom: p.denom, amount: String(amount) }],
    }),
  ).finish()
  const bodyBytes = TxBody.encode(
    TxBody.fromPartial({ timeoutHeight, messages: [{ typeUrl: '/cosmos.bank.v1beta1.MsgSend', value }] }),
  ).finish()
  const authInfoBytes = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [{ sequence }],
      fee: {
        amount: [{ denom: p.denom, amount: p.gasFee }],
        granter: sponsor,
        gasLimit: BigInt(p.gas),
      },
    }),
  ).finish()
  return TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes, signatures: [new Uint8Array([0])] })).finish()
}
vi.mock('../src/plugins/auth.js', () => ({
  authenticate: async (req: any) => {
    req.user = { id: ids[1] }
  },
  optionalAuthenticate: async () => {},
  authedRateLimitKey: () => 'mock',
}))
beforeAll(async () => {
  if (pgPool) {
    await pgPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  }
  const dir = new URL('../../../migrations/', import.meta.url)
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort())
    await db.exec(readFileSync(new URL(name, dir), 'utf8'))
  for (let i = 1; i <= 6; i++)
    ids[i] = (
      await query('INSERT INTO users(wallet_address,memo_code) VALUES ($1,$2) RETURNING id', [
        addr(i),
        'PLAYER' + i,
      ])
    ).rows[0].id
  await walletTick(pool, p, rpc, signer)
})
afterAll(async () => {
  await db.close()
})

it('defaults to closed, rejects fee wallets shared with principal, stale workers and configuration drift', async () => {
  expect(p.gas).toBe('200000')
  expect(p.grantGas).toBe('250000')
  expect(walletPolicy({}, net)).toBeUndefined()
  expect(walletPolicy({ ...env, WALLET_ESCROW_ENABLED: 'false' }, net)).toBeUndefined()
  expect(() => walletPolicy({ ...env, WALLET_FEE_GRANTER: p.address }, net)).toThrow()
  expect(() => walletPolicy({ ...env, WALLET_CONFIRMATIONS: '1' }, net)).toThrow()
  expect(() => walletPolicy({ ...env, ESCROW_CONTRACT: 'old' }, net)).toThrow()
  expect(await walletReady(pool, { ...p, chainId: 'other' })).toBe(false)
  expect(await walletReady(pool, p)).toBe(true)
  expect(await walletReady(pool, { ...p, gasFee: '1' })).toBe(false)
  await expect(walletTick(pool, p, { ...rpc, sponsorReady: async () => false }, signer)).rejects.toThrow(
    'fee grant',
  )
  expect(await walletReady(pool, p)).toBe(false)
  await expect(walletTick(pool, p, { ...rpc, getBalanceAt: async () => 1n }, signer)).rejects.toThrow('differ')
  expect(await walletReady(pool, p)).toBe(false)
  await walletTick(pool, p, rpc, signer)
})
it('HTTP defaults block paid games while free poker and chess still work', async () => {
  const app = Fastify()
  await app.register(sngRoutes, { pool, depositAddress: addr(10) })
  await app.register(chessRoutes, { pool })
  const timeControl = { initialTimeMs: 60000, incrementMs: 0 }
  try {
    for (const url of ['/api/sngs', '/api/chess']) {
      const post = (buyInAtom: string) => app.inject({ url, method: 'POST', payload: { buyInAtom, timeControl } })
      expect((await post('0.01')).statusCode).toBe(503)
      const res = await post('0')
      expect(res.statusCode).toBe(201)
      if (url === '/api/sngs') await sng.unregister(pool, res.json().id, ids[1])
      else await chess.cancelMatch(pool, res.json().id, ids[1])
    }
  } finally {
    await app.close()
  }
})
it('rejects premature, failed, ambiguous or mismatched transfers', () => {
  const r = tx('x', 1)
  expect(inspectReceipt(r, p, 99)).toBeUndefined()
  expect(inspectReceipt({ ...r, code: 5 }, p, 100)).toBeUndefined()
  expect(inspectReceipt({ ...r, messages: [...r.messages, ...r.messages] }, p, 100)?.exact).toBe(false)
  expect(inspectReceipt({ ...r, transfers: [] }, p, 100)?.exact).toBe(false)
  expect(inspectReceipt({ ...r, messages: [{ ...r.messages[0], toAddress: addr(5) }] }, p, 100)?.exact).toBe(false)
  expect(inspectReceipt(tx('x', 1, '101', 'other'), p, 100)?.exact).toBe(false)
})
it('funds a seat exactly once, quarantines wrong senders and pays all 404 units including rounding', async () => {
  const id = await poker(4)
  const other = await poker(2)
  const t = await ticket('poker', id, 1)
  await expect(ticket('poker', id, 1)).rejects.toThrow('awaiting')
  await expect(ticket('poker', other, 1)).rejects.toThrow('awaiting')
  await sng.cancelSng(pool, other, 'unused', true)
  await expect(ticket('poker', id, 2)).rejects.toThrow('creator')
  await ingestWalletTx(pool, p, tx(t.memo, 2), 100)
  await ingestWalletTx(pool, p, tx(t.memo, 1, '101', 'other'), 100)
  expect((await sng.getSng(pool, id))?.registrant_count).toBe(0)
  const r = tx(t.memo, 1)
  await ingestWalletTx(pool, p, r, 100)
  await ingestWalletTx(pool, p, r, 100)
  for (const i of [2, 3, 4]) await fund('poker', id, i)
  await sng.assignSeats(pool, id)
  const placements = [1, 2, 3, 4].map((i) => ({ userId: ids[i], place: i }))
  await sng.recordResults(pool, id, placements)
  await sng.recordResults(pool, id, placements)
  await sng.cancelSng(pool, id, 'late cancellation', true)
  expect((await payouts(id)).map((r: any) => r.amount).sort()).toEqual(['141', '263'])
  expect(await count('ledger_entries')).toBe(0)
})
it('rolls back both funding and seat on a database failure and retries the same hash', async () => {
  const id = await poker()
  const t = await ticket('poker', id, 1)
  const r = tx(t.memo, 1)
  const before = await count('wallet_receipts')
  await db.exec('ALTER TABLE sng_registrations ADD CONSTRAINT mock_failure CHECK (false) NOT VALID')
  await expect(ingestWalletTx(pool, p, r, 100)).rejects.toThrow()
  await db.exec('ALTER TABLE sng_registrations DROP CONSTRAINT mock_failure')
  expect(await count('wallet_receipts')).toBe(before)
  await ingestWalletTx(pool, p, r, 100)
  await sng.unregister(pool, id, ids[1])
  await ingestWalletTx(pool, p, { ...r, hash: hash() }, 100)
  expect((await payouts(id)).map((r: any) => r.amount)).toEqual(['101', '101'])
})
it('returns actual underpayment and late transfers, without funding another seat', async () => {
  const id = await poker()
  const a = await ticket('poker', id, 1)
  await ingestWalletTx(pool, p, tx(a.memo, 1, '99'), 100)
  const b = await ticket('poker', id, 1)
  await expect(query('UPDATE wallet_tickets SET sender=$2 WHERE memo=$1', [b.memo, addr(2)])).rejects.toThrow(
    'Immutable',
  )
  await query("UPDATE wallet_tickets SET status='expired' WHERE memo=$1", [b.memo])
  await expireWalletGames(pool)
  await ingestWalletTx(pool, p, tx(b.memo, 1), 100)
  expect((await payouts(id)).map((r: any) => r.amount)).toEqual(['99', '101'])
  expect((await sng.getSng(pool, id))?.registrant_count).toBe(0)
})
it('protects the entire early-end pot, including an eliminated entrant', async () => {
  const id = await poker(3)
  for (const i of [1, 2, 3]) await fund('poker', id, i)
  await sng.assignSeats(pool, id)
  await sng.markEliminated(pool, id, ids[3], 3)
  await sng.recordEarlyEnd(pool, id, [
    { userId: ids[1], chips: 1 },
    { userId: ids[2], chips: 3 },
  ])
  expect((await payouts(id)).map((r: any) => r.amount).sort()).toEqual(['228', '75'])
  expect(() => checkPot(new Map([['a', 10n]]), new Map([['b', 10n]]), 10n)).toThrow()
})
it('requires both chess deposits, atomically pays draws and a winner, returns cancelled stakes', async () => {
  for (const result of ['cancel', 'draw', 'white', 'paused']) {
    const id = await match()
    await expect(chess.joinMatch(pool, id, ids[2])).rejects.toThrow('Unfunded')
    await fund('chess', id, 1)
    if (result === 'cancel') {
      const late = await ticket('chess', id, 2)
      await chess.cancelMatch(pool, id, ids[1])
      await ingestWalletTx(pool, p, tx(late.memo, 2), 100)
    } else {
      await fund('chess', id, 2)
      const game = await chess.getMatch(pool, id)
      expect(game?.status).toBe('running')
      if (result === 'paused') {
        await chess.failRoom(pool, id)
        await chess.resolvePausedMatch(pool, id, 'refund')
      } else {
        const winner = result === 'white' ? game!.white_user_id : null
        await chess.recordResult(pool, id, result as 'white' | 'draw', winner)
        await chess.recordResult(pool, id, result as 'white' | 'draw', winner)
      }
    }
    const rows = await payouts(id)
    expect(rows.map((r: any) => r.amount)).toEqual(result === 'white' ? ['202'] : ['101', '101'])
    expect(rows.every((r: any) => r.kind === (['cancel', 'paused'].includes(result) ? 'refund' : 'prize'))).toBe(
      true,
    )
  }
  expect(await count('ledger_entries')).toBe(0)
})
it('does not convert a pre-existing contract into a wallet game or mint refunds', async () => {
  const { id } = await sng.createSngWithBuyIn(pool, 101n, { maxPlayers: 2 })
  await query("UPDATE sngs SET escrow_contract='legacy' WHERE id=$1", [id])
  await expect(ticket('poker', id, 1)).rejects.toThrow('legacy')
  await expect(sng.cancelSng(pool, id, 'refund', true)).rejects.toThrow('Legacy')
  expect(await count('legacy_escrow_review')).toBe(1)
  expect(await payouts(id)).toEqual([])
})
it('serves a scoped ticket and a read-only player confirmation', async () => {
  const app = Fastify()
  await app.register(sngRoutes, { pool, wallet: p, depositAddress: net.DEPOSIT_ADDRESS })
  await app.register(walletRoutes, { pool })
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/sngs',
      payload: { buyInAtom: '0.000101', maxPlayers: 2 },
    })
    expect(response.statusCode).toBe(201)
    const { id, ticket: t } = response.json()
    expect(t).toMatchObject({ amountUatom: '101', sender: addr(1), sponsor: p.sponsor })
    const path = '/api/wallet/' + t.memo
    expect((await app.inject(path)).json().status).toBe('pending')
    await ingestWalletTx(pool, p, tx(t.memo, 1), 100)
    expect((await app.inject(path)).json().status).toBe('held')
    expect((await app.inject({ method: 'DELETE', url: path })).statusCode).toBe(409)
    await sng.unregister(pool, id, ids[1])
  } finally {
    await app.close()
  }
})
it('persists before broadcast, never charges player gas, replays identical bytes and confirms once', async () => {
  signer.buildTxBytes.mockImplementation((to, value) => bytes(to, value, ''))
  await expect(sendNextPayment(pool, signer, p)).rejects.toThrow('sponsored')
  expect(signer.broadcastSync).not.toHaveBeenCalled()
  signer.buildTxBytes.mockImplementation((to, value) => bytes(to, value))
  signer.broadcastSync.mockImplementationOnce(async () => {
    expect(await count('wallet_attempts')).toBe(1)
    throw new Error('lost reply')
  })
  await expect(sendNextPayment(pool, signer, p)).rejects.toThrow('lost reply')
  signer.getTx.mockResolvedValue(null)
  await expect(walletTick(pool, p, rpc, signer)).rejects.toThrow('differ')
  expect(signer.broadcastSync).toHaveBeenCalledTimes(1)
  expect(await recoverPayment(pool, signer, p, 110, async () => {})).toBe(false)
  expect(Buffer.from(signer.broadcastSync.mock.calls[0][0])).toEqual(
    Buffer.from(signer.broadcastSync.mock.calls[1][0]),
  )
  signer.broadcastSync.mockRejectedValueOnce(new Error('Mempool rejected (code 19): tx already in mempool'))
  const totalsNow = await walletTotals(pool)
  const healthyRpc = { ...rpc, getHeight: async () => 110, getBalanceAt: async () => totalsNow.received - totalsNow.paid }
  await query("UPDATE wallet_cursor SET healthy_at = now() - interval '2 minutes'")
  await walletTick(pool, p, healthyRpc, signer)
  expect(await walletReady(pool, p)).toBe(true)
  signer.getTx.mockResolvedValue({ code: 0, height: 110 })
  await query("UPDATE wallet_cursor SET healthy_at = now() - interval '2 minutes'")
  await walletTick(pool, p, { ...healthyRpc, getHeight: async () => 111 }, signer)
  expect(await walletReady(pool, p)).toBe(true)
  expect(await recoverPayment(pool, signer, p, 112, async () => {})).toBe(true)
  expect(await recoverPayment(pool, signer, p, 115, async () => {})).toBe(true)
  const totals = await walletTotals(pool)
  expect(totals.paid).toBeGreaterThan(0n)
  expect(balanced(totals, totals.received - totals.paid)).toBe(true)
  expect(balanced(totals, totals.received - totals.paid - 1n)).toBe(false)
})
it('requires expiry plus sequence proof for a new attempt and never treats RPC failure as absence', async () => {
  signer.getTx.mockResolvedValue(null)
  signer.getSequenceAt.mockResolvedValue(10)
  const outcome = () => paymentOutcome(signer, 'X', 9n, 130n, 140, 3)
  expect(await outcome()).toBe('review')
  signer.getSequenceAt.mockResolvedValue(9)
  expect(await outcome()).toBe('expired')
  expect(signer.getSequenceAt).toHaveBeenCalledWith(131)
  signer.getTx.mockRejectedValueOnce(new Error('offline'))
  await expect(outcome()).rejects.toThrow('offline')
  signer.getTx.mockResolvedValue({ code: 4, height: 129 })
  expect(await outcome()).toBe('failed')
})

it('cancels the unpaid chess draft immediately on Keplr rejection and returns a late deposit', async () => {
  const app = Fastify()
  await app.register(chessRoutes, { pool, wallet: p })
  await app.register(walletRoutes, { pool })
  await query('UPDATE wallet_cursor SET healthy_at=now()')
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chess',
      payload: { buyInAtom: '0.000101', timeControl: { initialTimeMs: 60000, incrementMs: 0 } },
    })
    expect(response.statusCode).toBe(201)
    const { id, ticket: t } = response.json()
    expect((await app.inject({ method: 'DELETE', url: '/api/wallet/' + t.memo })).statusCode).toBe(200)
    expect((await chess.getMatch(pool, id))?.status).toBe('cancelled')
    await ingestWalletTx(pool, p, tx(t.memo, 1), 100)
    expect((await payouts(id)).map((r: any) => r.amount)).toEqual(['101'])
  } finally {
    await app.close()
  }
})
it('checks sponsored gas against expiration, denomination, remaining allowance and permitted message type', async () => {
  const { coversSend } = await import('../../chain/src/wallet-rpc.js')
  const { BasicAllowance, AllowedMsgAllowance } = types('cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js')
  const basic = (amount = '2500', denom = 'uatom', seconds = 11n) => ({
    typeUrl: BasicAllowance.typeUrl,
    value: BasicAllowance.encode(
      BasicAllowance.fromPartial({ spendLimit: [{ denom, amount }], expiration: { seconds } }),
    ).finish(),
  })
  expect(coversSend(basic(), p, 10n)).toBe(true)
  expect(coversSend(basic('2499'), p, 10n)).toBe(false)
  expect(coversSend(basic('2500', 'other'), p, 10n)).toBe(false)
  expect(coversSend(basic(), p, 11n)).toBe(false)
  expect(
    coversSend(
      {
        typeUrl: AllowedMsgAllowance.typeUrl,
        value: AllowedMsgAllowance.encode({
          allowance: basic(),
          allowedMessages: ['different'],
        }).finish(),
      },
      p,
      10n,
    ),
  ).toBe(false)
})
it('confirms all remaining prizes and refunds exactly once, leaving only quarantined funds', async () => {
  let sequence = 10
  const queue = await count('wallet_payments')
  const initial = await walletTotals(pool)
  let balance = initial.received - initial.paid
  const sent = vi.fn()
  const mockSigner = {
    ...signer,
    getAccountInfo: async () => ({ chainId: p.chainId, height: 123, accountNumber: 1, sequence }),
    buildTxBytes: async (to: string, amount: bigint, _fee: bigint, data: any, timeout: bigint) =>
      bytes(to, amount, p.sponsor, BigInt(data.sequence), timeout),
    broadcastSync: sent,
    getTx: async () => ({ code: 0, height: 121 }),
  }
  const chain = {
    ...rpc,
    getHeight: async () => 123,
    getBalanceAt: async (address: string, height: number) => {
      expect([address, height]).toEqual([p.address, 121])
      return balance
    },
  }
  for (let i = 0; i < queue; i++) {
    await walletTick(pool, p, chain, mockSigner)
    const {
      rows: [a],
    } = await query(
      "SELECT p.amount::text FROM wallet_attempts a JOIN wallet_payments p ON p.id=a.payment_id WHERE a.status='signed'",
    )
    if (a) {
      balance -= BigInt(a.amount)
      sequence++
    }
  }
  await walletTick(pool, p, chain, mockSigner)
  expect(sent).toHaveBeenCalledTimes(queue - 1)
  const totals = await walletTotals(pool)
  expect(totals.owed).toBe(0n)
  expect(totals.held).toBe(0n)
  expect(balance).toBe(101n)
  expect(totals.received).toBe(totals.paid + totals.review)
  expect(await count('ledger_entries')).toBe(0)
})

it('enforces fee reserve before new buy-ins, warns early, keeps draining owed payouts, and clears alerts on top-up', async () => {
  const { allowanceLimit, coversSend } = await import('../../chain/src/wallet-rpc.js')
  const { BasicAllowance, PeriodicAllowance } = types('cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js')
  const limited = {
    typeUrl: BasicAllowance.typeUrl,
    value: BasicAllowance.encode(
      BasicAllowance.fromPartial({ spendLimit: [{ denom: 'uatom', amount: '50000' }], expiration: { seconds: 99n } }),
    ).finish(),
  }
  const unlimited = {
    typeUrl: BasicAllowance.typeUrl,
    value: BasicAllowance.encode(BasicAllowance.fromPartial({ spendLimit: [] })).finish(),
  }
  const periodic = {
    typeUrl: PeriodicAllowance.typeUrl,
    value: PeriodicAllowance.encode(
      PeriodicAllowance.fromPartial({
        basic: { spendLimit: [{ denom: 'uatom', amount: '100000' }], expiration: { seconds: 99n } },
        periodSpendLimit: [{ denom: 'uatom', amount: '20000' }],
        periodCanSpend: [{ denom: 'uatom', amount: '7500' }],
        periodReset: { seconds: 50n },
      }),
    ).finish(),
  }
  expect(allowanceLimit(limited, p, 10n)).toEqual({ ok: true, limit: 50000n })
  expect(coversSend(limited, p, 10n, 50000n)).toBe(true)
  expect(coversSend(limited, p, 10n, 50001n)).toBe(false)
  expect(allowanceLimit(unlimited, p, 10n)).toEqual({ ok: true, limit: undefined })
  expect(allowanceLimit(periodic, p, 10n)).toEqual({ ok: true, limit: 7500n })
  expect(allowanceLimit(periodic, p, 50n)).toEqual({ ok: true, limit: 20000n })

  // Policy with small thresholds: minReserve=3 txs, warn=6 txs (gasFee=2500)
  const reservePolicy = walletPolicy({ ...env, WALLET_FEE_MIN_TXS: '3', WALLET_FEE_WARN_TXS: '6' }, net)!
  expect(reservePolicy.feeMinReserveTxs).toBe(3)
  expect(reservePolicy.feeWarnTxs).toBe(6)

  // Create 1 owed payout (refund) so openObligations = 1 -> minReserve = (1+3)*2500 = 10000, warn = (1+6)*2500 = 17500
  const id = await poker()
  await query('UPDATE wallet_cursor SET healthy_at=now()')
  await fund('poker', id, 1)
  await sng.unregister(pool, id, ids[1])

  const openAlerts = async (reason: string) =>
    (await query('SELECT detail FROM alerts WHERE reason=$1 AND resolved_at IS NULL', [reason])).rows

  const initial = await walletTotals(pool)
  let balance = initial.received - initial.paid
  let availableFee = 15000n // between minReserve (10000) and warn (17500)
  let sequence = 50
  const sent = vi.fn()
  const mockSigner = {
    ...signer,
    getAccountInfo: async () => ({ chainId: p.chainId, height: 135, accountNumber: 1, sequence }),
    buildTxBytes: async (to: string, amount: bigint, _fee: bigint, data: any, timeout: bigint) =>
      bytes(to, amount, p.sponsor, BigInt(data.sequence), timeout),
    broadcastSync: sent,
    getTx: async () => ({ code: 0, height: 131 }),
  }
  const budgetRpc = {
    ...rpc,
    getHeight: async () => 135,
    getBalanceAt: async () => balance,
    sponsorBudget: async () => ({ ready: availableFee >= 2500n, availableFee }),
  }

  // 1) Warning zone: new games stay open (walletReady=true), warning alert raised, owed payout sent
  await walletTick(pool, reservePolicy, budgetRpc, mockSigner)
  expect(await walletReady(pool, reservePolicy)).toBe(true)
  expect(await openAlerts('wallet_fee_low')).toHaveLength(1)
  expect(await openAlerts('wallet_fee_reserve_low')).toHaveLength(0)
  expect(sent).toHaveBeenCalledTimes(1)

  // Confirm that payout
  balance -= 101n
  sequence++
  await walletTick(pool, reservePolicy, budgetRpc, mockSigner)

  // 2) Create another owed payout while availableFee drops below minReserve (5000 < (1+3)*2500=10000), still >= 2500
  const id2 = await poker()
  await fund('poker', id2, 1)
  await sng.unregister(pool, id2, ids[1])
  balance += 101n
  availableFee = 5000n
  await walletTick(pool, reservePolicy, budgetRpc, mockSigner)
  // New paid buy-ins MUST be blocked, reserve alert raised, yet the existing owed payout MUST still be sent!
  expect(await walletReady(pool, reservePolicy)).toBe(false)
  expect(await openAlerts('wallet_fee_reserve_low')).toHaveLength(1)
  expect(sent).toHaveBeenCalledTimes(2)
  await expect(ticket('poker', await poker(), 2)).rejects.toThrow('pending')

  // Confirm 2nd payout
  balance -= 101n
  sequence++
  await walletTick(pool, reservePolicy, budgetRpc, mockSigner)

  // 3) Completely dry (< 1 tx): worker pauses and throws
  availableFee = 2499n
  await expect(walletTick(pool, reservePolicy, budgetRpc, mockSigner)).rejects.toThrow('fee grant')
  expect(await walletReady(pool, reservePolicy)).toBe(false)

  // 4) Topped up above warn threshold (>= 6*2500=15000 with 0 obligations): alerts auto-resolve & paid games reopen
  availableFee = 20000n
  await walletTick(pool, reservePolicy, budgetRpc, mockSigner)
  expect(await walletReady(pool, reservePolicy)).toBe(true)
  expect(await openAlerts('wallet_fee_low')).toHaveLength(0)
  expect(await openAlerts('wallet_fee_reserve_low')).toHaveLength(0)
})

it('preserves healthy_at across transient RPC errors until 45s TTL while keeping immediate fail-closed on hard invariants', async () => {
  const { BroadcastRejectedError } = await import('@poker/chain')
  const netErr = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) })
  expect(isTransientRpcError(netErr)).toBe(true)
  expect(isTransientRpcError(new Error('Bad status on response: 503'))).toBe(true)
  expect(isTransientRpcError(new Error('RPC HTTP 429: Too Many Requests'))).toBe(true)
  expect(isTransientRpcError(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))).toBe(true)
  // Hard invariants and unknown/DB/mempool errors must remain fail-closed
  expect(isTransientRpcError(new Error('Wallet journal and chain differ. Signing paused.'))).toBe(false)
  expect(isTransientRpcError(new Error('Wallet fee grant unavailable'))).toBe(false)
  expect(isTransientRpcError(new Error('Wallet sequence changed, payment needs review'))).toBe(false)
  expect(isTransientRpcError(new Error('Wallet scope or chain height mismatch'))).toBe(false)
  expect(isTransientRpcError(new Error('Escrow signer mismatch'))).toBe(false)
  expect(isTransientRpcError(new BroadcastRejectedError('Mempool rejected (code 32): account sequence mismatch'))).toBe(false)
  expect(isTransientRpcError(Object.assign(new Error('timeout'), { severity: 'ERROR', code: '57014' }))).toBe(false)

  const openPaused = async () =>
    (await query("SELECT id FROM alerts WHERE reason='wallet_worker_paused' AND resolved_at IS NULL")).rows

  const totals = await walletTotals(pool)
  const balance = totals.received - totals.paid
  const okRpc = {
    ...rpc,
    getHeight: async () => 140,
    getBalanceAt: async () => balance,
  }
  await walletTick(pool, p, okRpc, signer)
  expect(await walletReady(pool, p)).toBe(true)
  expect(await openPaused()).toHaveLength(0)

  // Transient RPC errors (503 / ECONNRESET) throw, do NOT wipe healthy_at or raise wallet_worker_paused
  await expect(
    walletTick(pool, p, { ...okRpc, getHeight: async () => { throw new Error('Bad status on response: 503') } }, signer),
  ).rejects.toThrow('503')
  expect(await walletReady(pool, p)).toBe(true)
  expect(await openPaused()).toHaveLength(0)

  await expect(
    walletTick(pool, p, { ...okRpc, getBalanceAt: async () => { throw netErr } }, signer),
  ).rejects.toThrow('fetch failed')
  expect(await walletReady(pool, p)).toBe(true)
  expect(await openPaused()).toHaveLength(0)

  // If transient outage persists past 45s TTL, walletReady naturally flips false (fail-closed)
  await query("UPDATE wallet_cursor SET healthy_at = now() - interval '46 seconds'")
  expect(await walletReady(pool, p)).toBe(false)

  // Restore health, then verify hard invariants STILL fail-closed immediately (healthy_at=NULL + alert)
  await walletTick(pool, p, okRpc, signer)
  expect(await walletReady(pool, p)).toBe(true)

  for (const [badRpc, expectedMsg] of [
    [{ ...okRpc, getBalanceAt: async () => balance + 1n }, 'differ'],
    [{ ...okRpc, sponsorReady: async () => false }, 'fee grant'],
    [{ ...okRpc, getHeight: async () => 100 }, 'height mismatch'],
  ] as const) {
    await expect(walletTick(pool, p, badRpc, signer)).rejects.toThrow(expectedMsg)
    expect(await walletReady(pool, p)).toBe(false)
    expect(await openPaused()).toHaveLength(1)
    await walletTick(pool, p, okRpc, signer)
    expect(await walletReady(pool, p)).toBe(true)
    expect(await openPaused()).toHaveLength(0)
  }
})

it('rejects stale RPC sequence or lagging height before signing, and checks getTx on code 32 rebroadcast', async () => {
  const { BroadcastRejectedError } = await import('@poker/chain')
  // Create a new owed refund payout
  const id = await poker()
  await fund('poker', id, 1)
  await sng.unregister(pool, id, ids[1])

  const { rows: [seqRow] } = await query(`SELECT max(sequence)::text AS max_seq FROM wallet_attempts WHERE status='confirmed'`)
  const maxConfirmed = Number(seqRow.max_seq)
  expect(maxConfirmed).toBeGreaterThanOrEqual(50)

  const beforeAttempts = await count('wallet_attempts')
  const buildSpy = vi.fn()
  const broadcastSpy = vi.fn()

  // 1) Lagging RPC returning stale sequence <= maxConfirmed must fail with transient RPC error BEFORE signing/inserting
  const staleSeqSigner = {
    ...signer,
    getAccountInfo: async () => ({ chainId: p.chainId, height: 150, accountNumber: 1, sequence: maxConfirmed }),
    buildTxBytes: buildSpy,
    broadcastSync: broadcastSpy,
  }
  await expect(sendNextPayment(pool, staleSeqSigner, p, 148)).rejects.toThrow(/stale account sequence/i)
  expect(buildSpy).not.toHaveBeenCalled()
  expect(broadcastSpy).not.toHaveBeenCalled()
  expect(await count('wallet_attempts')).toBe(beforeAttempts)

  // Verify walletTick treats stale sequence as transient RPC error (healthy_at preserved)
  const totals = await walletTotals(pool)
  const balance = totals.received - totals.paid
  const okRpc = { ...rpc, getHeight: async () => 150, getBalanceAt: async () => balance }
  await expect(walletTick(pool, p, okRpc, staleSeqSigner)).rejects.toThrow(/stale account sequence/i)
  expect(await walletReady(pool, p)).toBe(true)

  // 2) Lagging RPC returning height < minHeight also aborts transiently before signing
  const staleHeightSigner = {
    ...signer,
    getAccountInfo: async () => ({ chainId: p.chainId, height: 147, accountNumber: 1, sequence: maxConfirmed + 1 }),
    buildTxBytes: buildSpy,
    broadcastSync: broadcastSpy,
  }
  await expect(sendNextPayment(pool, staleHeightSigner, p, 148)).rejects.toThrow(/signer height 147 behind 148/i)
  expect(buildSpy).not.toHaveBeenCalled()
  expect(await count('wallet_attempts')).toBe(beforeAttempts)

  // 3) Up-to-date sequence signs & stores attempt cleanly
  const nextSeq = maxConfirmed + 1
  const freshSigner = {
    ...signer,
    getAccountInfo: async () => ({ chainId: p.chainId, height: 150, accountNumber: 1, sequence: nextSeq }),
    buildTxBytes: async (to: string, amount: bigint, _fee: bigint, data: any, timeout: bigint) =>
      bytes(to, amount, p.sponsor, BigInt(data.sequence), timeout),
    broadcastSync: vi.fn().mockResolvedValue(undefined),
    getTx: vi.fn(),
  }
  await sendNextPayment(pool, freshSigner, p, 148)
  expect(await count('wallet_attempts')).toBe(beforeAttempts + 1)

  // 4) recoverPayment: code 32 on rebroadcast re-checks getTx(hash):
  //    a) if tx landed on-chain in the meantime, returns false cleanly without error
  freshSigner.getTx
    .mockResolvedValueOnce(null) // initial paymentOutcome check -> 'rebroadcast'
    .mockResolvedValueOnce({ code: 0, height: 151 }) // re-check after code 32 -> landed!
  freshSigner.broadcastSync.mockRejectedValueOnce(new BroadcastRejectedError('Mempool rejected (code 32): account sequence mismatch'))
  expect(await recoverPayment(pool, freshSigner, p, 151, async () => {})).toBe(false)
  expect(freshSigner.getTx).toHaveBeenCalledTimes(2)

  //    b) if tx is still NOT on-chain after code 32, rethrows BroadcastRejectedError (fail-closed)
  freshSigner.getTx.mockReset()
  freshSigner.getTx.mockResolvedValue(null)
  freshSigner.broadcastSync.mockRejectedValueOnce(new BroadcastRejectedError('Mempool rejected (code 32): account sequence mismatch'))
  await expect(recoverPayment(pool, freshSigner, p, 151, async () => {})).rejects.toThrow(/code 32/i)

  // Clean up: confirm the attempt so DB stays consistent
  freshSigner.getTx.mockResolvedValue({ code: 0, height: 151 })
  expect(await recoverPayment(pool, freshSigner, p, 153, async () => {})).toBe(true)
})

it('retries lagging load-balanced RPC nodes and treats persistent height lag as transient while keeping real errors fail-closed', async () => {
  const { createWalletRpcFromClients } = await import('../../chain/src/wallet-rpc.js')
  const { QueryBalanceResponse } = types('cosmjs-types/cosmos/bank/v1beta1/query.js')
  const { QueryAllowanceResponse } = types('cosmjs-types/cosmos/feegrant/v1beta1/query.js')
  const { BasicAllowance, AllowedMsgAllowance } = types('cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js')

  const validAllowanceBytes = QueryAllowanceResponse.encode({
    allowance: {
      granter: p.sponsor,
      grantee: p.address,
      allowance: {
        typeUrl: AllowedMsgAllowance.typeUrl,
        value: AllowedMsgAllowance.encode(
          AllowedMsgAllowance.fromPartial({
            allowedMessages: ['/cosmos.bank.v1beta1.MsgSend'],
            allowance: {
              typeUrl: BasicAllowance.typeUrl,
              value: BasicAllowance.encode(
                BasicAllowance.fromPartial({ spendLimit: [{ denom: p.denom, amount: '50000' }] }),
              ).finish(),
            },
          }),
        ).finish(),
      },
    },
  }).finish()
  const balanceBytes = (amt: string) =>
    QueryBalanceResponse.encode({ balance: { denom: p.denom, amount: amt } }).finish()

  const baseRpc = { getHeight: async () => 200, getIncomingTxs: async () => [] }
  const freshStatus = () => ({
    nodeInfo: { network: p.chainId },
    syncInfo: { catchingUp: false, latestBlockHeight: 200, latestBlockTime: new Date() },
  })

  // 1) Transient wrong response height recovers on retry
  let abciCalls = 0
  const retryingRpc = createWalletRpcFromClients(
    baseRpc,
    { status: async () => freshStatus() },
    {
      queryAbci: async (path, _req, height) => {
        abciCalls++
        if (abciCalls === 1) return { height: (height ?? 0) - 1, value: new Uint8Array() }
        if (path.includes('Allowance')) return { height: height!, value: validAllowanceBytes }
        return { height: height!, value: balanceBytes('50000') }
      },
    },
    p,
    { maxAttempts: 3, retryDelayMs: 0 },
  )
  expect(await retryingRpc.getBalanceAt(p.address, 198)).toBe(50000n)
  expect(abciCalls).toBe(2)

  // 2) Persistent wrong height throws transient RPC error (never trips hard pause)
  const wrongHeightRpc = createWalletRpcFromClients(
    baseRpc,
    { status: async () => freshStatus() },
    { queryAbci: async () => ({ height: 197, value: new Uint8Array() }) },
    p,
    { maxAttempts: 2, retryDelayMs: 0 },
  )
  let wrongHeightErr: unknown
  try {
    await wrongHeightRpc.getBalanceAt(p.address, 198)
  } catch (e) {
    wrongHeightErr = e
  }
  expect(wrongHeightErr).toBeInstanceOf(Error)
  expect((wrongHeightErr as Error).message).toMatch(/RPC temporarily unavailable/i)
  expect(isTransientRpcError(wrongHeightErr)).toBe(true)

  // 3) Lagging status node retries and recovers; persistent lag throws transient RPC error (NOT { ready: false })
  let statusCalls = 0
  const laggingRecoverRpc = createWalletRpcFromClients(
    baseRpc,
    {
      status: async () => {
        statusCalls++
        return statusCalls === 1
          ? { nodeInfo: { network: p.chainId }, syncInfo: { catchingUp: false, latestBlockHeight: 199, latestBlockTime: new Date() } }
          : freshStatus()
      },
    },
    {
      queryAbci: async (path, _req, height) =>
        path.includes('Allowance')
          ? { height: height!, value: validAllowanceBytes }
          : { height: height!, value: balanceBytes('50000') },
    },
    p,
    { maxAttempts: 3, retryDelayMs: 0 },
  )
  expect(await laggingRecoverRpc.sponsorBudget(198)).toEqual({ ready: true, availableFee: 50000n })
  expect(statusCalls).toBe(2)

  const persistentLagRpc = createWalletRpcFromClients(
    baseRpc,
    {
      status: async () => ({
        nodeInfo: { network: p.chainId },
        syncInfo: { catchingUp: false, latestBlockHeight: 199, latestBlockTime: new Date() },
      }),
    },
    { queryAbci: async () => ({ height: 198, value: validAllowanceBytes }) },
    p,
    { maxAttempts: 2, retryDelayMs: 0 },
  )
  let lagErr: unknown
  try {
    await persistentLagRpc.sponsorBudget(198)
  } catch (e) {
    lagErr = e
  }
  expect(lagErr).toBeInstanceOf(Error)
  expect((lagErr as Error).message).toMatch(/RPC temporarily unavailable: lagging node height/i)
  expect(isTransientRpcError(lagErr)).toBe(true)

  // 4) Hard failures remain fail-closed ({ ready: false, availableFee: 0n })
  const wrongChainRpc = createWalletRpcFromClients(
    baseRpc,
    {
      status: async () => ({
        nodeInfo: { network: 'other-chain' },
        syncInfo: { catchingUp: false, latestBlockHeight: 200, latestBlockTime: new Date() },
      }),
    },
    { queryAbci: async () => ({ height: 198, value: validAllowanceBytes }) },
    p,
    { maxAttempts: 2, retryDelayMs: 0 },
  )
  expect(await wrongChainRpc.sponsorBudget(198)).toEqual({ ready: false, availableFee: 0n })

  const catchingUpRpc = createWalletRpcFromClients(
    baseRpc,
    {
      status: async () => ({
        nodeInfo: { network: p.chainId },
        syncInfo: { catchingUp: true, latestBlockHeight: 200, latestBlockTime: new Date() },
      }),
    },
    { queryAbci: async () => ({ height: 198, value: validAllowanceBytes }) },
    p,
    { maxAttempts: 2, retryDelayMs: 0 },
  )
  expect(await catchingUpRpc.sponsorBudget(198)).toEqual({ ready: false, availableFee: 0n })

  // 5) Small head lag behind cursor in walletTick is transient (preserves healthy_at, no alert)
  const totals = await walletTotals(pool)
  const balance = totals.received - totals.paid
  const openPaused = async () =>
    (await query("SELECT id FROM alerts WHERE reason='wallet_worker_paused' AND resolved_at IS NULL")).rows
  const syncedRpc = { ...rpc, getHeight: async () => 160, getBalanceAt: async () => balance }
  await walletTick(pool, p, syncedRpc, signer)
  expect(await walletReady(pool, p)).toBe(true)
  expect(await openPaused()).toHaveLength(0)

  await expect(walletTick(pool, p, { ...syncedRpc, getHeight: async () => 158 }, signer)).rejects.toThrow(
    /RPC temporarily unavailable: lagging head height/i,
  )
  expect(await walletReady(pool, p)).toBe(true)
  expect(await openPaused()).toHaveLength(0)
})

it('serves GET /api/wallet/pending with full ticket schema and blocks duplicate POST /api/sngs & /api/chess without creating junk rows', async () => {
  await query("UPDATE wallet_feegrants SET status='expired' WHERE status='pending'")
  await query("UPDATE wallet_tickets SET status='expired' WHERE status='pending'")
  await query('UPDATE wallet_cursor SET healthy_at=now()')

  const app = Fastify()
  await app.register(sngRoutes, { pool, wallet: p, depositAddress: net.DEPOSIT_ADDRESS })
  await app.register(chessRoutes, { pool, wallet: p })
  await app.register(walletRoutes, { pool, wallet: p })
  try {
    // 1) No pending ticket initially
    const emptyRes = await app.inject({ method: 'GET', url: '/api/wallet/pending' })
    expect(emptyRes.statusCode).toBe(200)
    expect(emptyRes.headers['cache-control']).toBe('no-store')
    expect(emptyRes.json()).toEqual({ pending: null })

    // 2) Create paid poker SNG -> pending ticket returned with all fields
    const createSng = await app.inject({
      method: 'POST',
      url: '/api/sngs',
      payload: { buyInAtom: '0.000101', maxPlayers: 2 },
    })
    expect(createSng.statusCode).toBe(201)
    const { id: sngId, ticket: t } = createSng.json()

    await query("UPDATE wallet_feegrants SET status='active', error=NULL WHERE ticket=$1", [t.memo])

    const pendingRes = await app.inject({ method: 'GET', url: '/api/wallet/pending' })
    expect(pendingRes.statusCode).toBe(200)
    expect(pendingRes.json()).toEqual({
      pending: {
        memo: t.memo,
        sender: addr(1),
        depositAddress: p.address,
        amountUatom: '101',
        expiresAt: expect.any(String),
        chainId: p.chainId,
        denom: p.denom,
        sponsor: p.sponsor,
        gas: p.gas,
        gasFee: p.gasFee,
        feegrantStatus: 'active',
        feegrantError: null,
        gameType: 'poker',
        gameId: sngId,
      },
    })

    // 3) Retry POST /api/sngs and POST /api/chess while pending -> 409 PENDING_WALLET_TICKET with ZERO junk rows created!
    const sngsBefore = await count('sngs')
    const chessBefore = await count('chess_matches')

    const dupSng = await app.inject({
      method: 'POST',
      url: '/api/sngs',
      payload: { buyInAtom: '0.000101', maxPlayers: 2 },
    })
    expect(dupSng.statusCode).toBe(409)
    expect(dupSng.json().code).toBe('PENDING_WALLET_TICKET')
    expect(await count('sngs')).toBe(sngsBefore)

    const dupChess = await app.inject({
      method: 'POST',
      url: '/api/chess',
      payload: { buyInAtom: '0.000101', timeControl: { initialTimeMs: 60000, incrementMs: 0 } },
    })
    expect(dupChess.statusCode).toBe(409)
    expect(dupChess.json().code).toBe('PENDING_WALLET_TICKET')
    expect(await count('chess_matches')).toBe(chessBefore)

    // 4) Cancel pending ticket -> /api/wallet/pending returns null, paid chess creation succeeds and appears as pending
    expect((await app.inject({ method: 'DELETE', url: '/api/wallet/' + t.memo })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/wallet/pending' })).json()).toEqual({ pending: null })

    const createChess = await app.inject({
      method: 'POST',
      url: '/api/chess',
      payload: { buyInAtom: '0.000101', timeControl: { initialTimeMs: 60000, incrementMs: 0 } },
    })
    expect(createChess.statusCode).toBe(201)
    const { id: chessId, ticket: ct } = createChess.json()
    const pendingChess = (await app.inject({ method: 'GET', url: '/api/wallet/pending' })).json()
    expect(pendingChess.pending).toMatchObject({
      memo: ct.memo,
      gameType: 'chess',
      gameId: chessId,
      feegrantStatus: 'pending',
    })

    // 5) Expired pending ticket is ignored by GET /api/wallet/pending and does not block a new paid SNG
    await app.inject({ method: 'DELETE', url: '/api/wallet/' + ct.memo })
    const expiredSng = await poker(2)
    await query(
      `INSERT INTO wallet_tickets(memo,game_type,game_id,sng_id,user_id,sender,amount,expires_at)
       VALUES ($1,'poker',$2,$2,$3,$4,'101',now() - interval '1 second')`,
      ['M' + 'e'.repeat(32), expiredSng, ids[1], addr(1)],
    )
    expect((await app.inject({ method: 'GET', url: '/api/wallet/pending' })).json()).toEqual({ pending: null })
    const afterExpire = await app.inject({
      method: 'POST',
      url: '/api/sngs',
      payload: { buyInAtom: '0.000101', maxPlayers: 2 },
    })
    expect(afterExpire.statusCode).toBe(201)
    await app.inject({ method: 'DELETE', url: '/api/wallet/' + afterExpire.json().ticket.memo })
    await sng.cancelSng(pool, expiredSng, 'test cleanup', true)
  } finally {
    await app.close()
  }
})
