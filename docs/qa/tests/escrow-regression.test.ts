import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import pg from 'pg'
import { toBech32 } from '@cosmjs/encoding'
import { AuthInfo, Fee, SignerInfo, TxBody, TxRaw } from 'cosmjs-types/cosmos/tx/v1beta1/tx.js'
import { MsgSend } from 'cosmjs-types/cosmos/bank/v1beta1/tx.js'
import { SignMode } from 'cosmjs-types/cosmos/tx/signing/v1beta1/signing.js'
import * as ledger from '@poker/ledger'
import * as sng from '@poker/sng'
import * as chess from '@poker/chess-match'
import {
  balanced,
  inspectReceipt,
  receiptAction,
  reconcileSolvency,
  recoverPayment,
  sendNextPayment,
  txHashFromBytes,
  walletPolicy,
  walletTotals,
  type SigningAdapter,
  type TxData,
  type WalletPolicy,
} from '@poker/chain'
import { cancelTicket, expireWalletGames, ingestWalletTx, issueTicket, walletReady } from '@poker/api-wallet'
import { walletTick } from '@poker/api-wallet-worker'

pg.types.setTypeParser(20, BigInt)

const addr = (seed: number) => toBech32('cosmos', new Uint8Array(20).fill(seed))
const ESCROW_ADDR = addr(1)
const SPONSOR_ADDR = addr(2)
const LEGACY_DEPOSIT_ADDR = addr(3)
const ALICE_ADDR = addr(11)
const BOB_ADDR = addr(12)
const CAROL_ADDR = addr(13)

const POLICY: WalletPolicy = walletPolicy(
  {
    WALLET_ESCROW_ENABLED: 'true',
    WALLET_ESCROW_ADDRESS: ESCROW_ADDR,
    WALLET_FEE_GRANTER: SPONSOR_ADDR,
    WALLET_CONFIRMATIONS: '3',
    WALLET_START_HEIGHT: '100',
    WALLET_GAS: '100000',
    WALLET_GAS_FEE: '2500',
  },
  {
    CHAIN_ID: 'cosmoshub-4',
    DENOM: 'uatom',
    BECH32_PREFIX: 'cosmos',
    DEPOSIT_ADDRESS: LEGACY_DEPOSIT_ADDR,
    RPC_URL: 'https://rpc.mock.local',
  },
)!

function hexHash(label: string): string {
  return createHash('sha256').update(label).digest('hex').toUpperCase()
}

function makeInboundTx(opts: {
  label: string
  height: number
  sender: string
  to?: string
  amount: bigint
  denom?: string
  memo: string
  code?: number
  extraMsg?: boolean
}): TxData {
  const to = opts.to ?? ESCROW_ADDR
  const denom = opts.denom ?? 'uatom'
  const msg = {
    typeUrl: '/cosmos.bank.v1beta1.MsgSend',
    fromAddress: opts.sender,
    toAddress: to,
    amount: [{ denom, amount: String(opts.amount) }],
  }
  return {
    hash: hexHash(opts.label),
    code: opts.code ?? 0,
    height: opts.height,
    memo: opts.memo,
    messages: opts.extraMsg ? [msg, msg] : [msg],
    transfers: [{ recipient: to, sender: opts.sender, amount: `${opts.amount}${denom}` }],
  }
}

function buildMockTxBytes(params: {
  from: string
  to: string
  amount: bigint
  fee: bigint
  gas: bigint
  granter: string
  sequence: bigint
  timeoutHeight: bigint
}): Uint8Array {
  const body = TxBody.encode(
    TxBody.fromPartial({
      messages: [
        {
          typeUrl: '/cosmos.bank.v1beta1.MsgSend',
          value: MsgSend.encode(
            MsgSend.fromPartial({
              fromAddress: params.from,
              toAddress: params.to,
              amount: [{ denom: 'uatom', amount: String(params.amount) }],
            }),
          ).finish(),
        },
      ],
      timeoutHeight: params.timeoutHeight,
    }),
  ).finish()

  const authInfo = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [
        SignerInfo.fromPartial({
          modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } },
          sequence: params.sequence,
        }),
      ],
      fee: Fee.fromPartial({
        amount: [{ denom: 'uatom', amount: String(params.fee) }],
        gasLimit: params.gas,
        granter: params.granter,
        payer: '',
      }),
    }),
  ).finish()

  return TxRaw.encode(
    TxRaw.fromPartial({
      bodyBytes: body,
      authInfoBytes: authInfo,
      signatures: [randomBytes(64)],
    }),
  ).finish()
}

function createMockSigner(state: {
  head: number
  sequence: number
  chainTxs: Map<string, { code: number; height: number }>
  broadcasts: string[]
  failBroadcast?: boolean
  seqAtHeight?: Map<number, number>
}): SigningAdapter {
  return {
    fromAddress: ESCROW_ADDR,
    async getAccountInfo() {
      return { accountNumber: 7, sequence: state.sequence, chainId: POLICY.chainId, height: state.head }
    },
    async buildTxBytes(to, amountUatom, feeUatom, signerData, timeoutHeight) {
      return buildMockTxBytes({
        from: ESCROW_ADDR,
        to,
        amount: amountUatom,
        fee: feeUatom,
        gas: BigInt(POLICY.gas),
        granter: POLICY.sponsor,
        sequence: BigInt(signerData.sequence),
        timeoutHeight,
      })
    },
    async broadcastSync(txBytes) {
      const hash = txHashFromBytes(txBytes)
      state.broadcasts.push(hash)
      if (state.failBroadcast) throw new Error('Simulated broadcast drop')
    },
    async getTx(hash) {
      return state.chainTxs.get(hash) ?? null
    },
    async getSequenceAt(height) {
      return state.seqAtHeight?.get(height) ?? state.sequence
    },
  }
}

let pool: pg.Pool

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  pool = new pg.Pool({ connectionString: databaseUrl })
  ledger.init({ connectionString: databaseUrl })
})

afterAll(async () => {
  await ledger.close()
  await pool.end()
})

beforeEach(async () => {
  await pool.query(`
    TRUNCATE wallet_attempts, wallet_payments, wallet_receipts, wallet_tickets, wallet_cursor,
             room_registry, hand_histories, chess_histories, chess_matches,
             sng_registrations, sngs, sng_templates,
             withdrawals, alerts, admin_actions, ledger_entries, users
    CASCADE
  `)
  await pool.query(
    `INSERT INTO users (telegram_id, first_name, memo_code) VALUES (0, 'House', 'HOUSE000')`,
  )
  await sng.createTemplate(pool, {
    name: 'Default 2-max',
    buyin_uatom: 1_000_000n,
    fee_uatom: 0n,
    max_players: 2,
    starting_chips: 1500,
    blind_structure: [{ level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 300_000 }],
    active: true,
  })
  await pool.query(
    `INSERT INTO wallet_cursor (chain_id, denom, address, sponsor, confirmations, start_height, gas, gas_fee, height, healthy_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 120, now())`,
    [POLICY.chainId, POLICY.denom, POLICY.address, POLICY.sponsor, POLICY.confirmations, POLICY.startHeight, POLICY.gas, POLICY.gasFee],
  )
})

async function makeUser(wallet: string) {
  return ledger.createWalletUser(wallet)
}

describe('QA Escrow Regression — Policy, Deposits, Zero-Rake, Refunds, Double-Pay, Restart & Reconciliation', () => {
  it('enforces default disabled flag and rejects overlapping escrow/sponsor/legacy wallets', () => {
    expect(walletPolicy({ WALLET_ESCROW_ENABLED: 'false' }, {
      CHAIN_ID: 'cosmoshub-4', DENOM: 'uatom', BECH32_PREFIX: 'cosmos', DEPOSIT_ADDRESS: LEGACY_DEPOSIT_ADDR, RPC_URL: 'https://rpc.mock',
    })).toBeUndefined()

    expect(() => walletPolicy(
      {
        WALLET_ESCROW_ENABLED: 'true',
        WALLET_ESCROW_ADDRESS: ESCROW_ADDR,
        WALLET_FEE_GRANTER: ESCROW_ADDR, // same as escrow!
        WALLET_START_HEIGHT: '100',
        WALLET_GAS_FEE: '2500',
      },
      { CHAIN_ID: 'cosmoshub-4', DENOM: 'uatom', BECH32_PREFIX: 'cosmos', DEPOSIT_ADDRESS: LEGACY_DEPOSIT_ADDR, RPC_URL: 'https://rpc.mock' },
    )).toThrow()

    expect(() => walletPolicy(
      {
        WALLET_ESCROW_ENABLED: 'true',
        WALLET_ESCROW_ADDRESS: ESCROW_ADDR,
        WALLET_FEE_GRANTER: SPONSOR_ADDR,
        WALLET_START_HEIGHT: '100',
        WALLET_GAS_FEE: '2500',
        FREE_PLAY: 'true',
      },
      { CHAIN_ID: 'cosmoshub-4', DENOM: 'uatom', BECH32_PREFIX: 'cosmos', DEPOSIT_ADDRESS: LEGACY_DEPOSIT_ADDR, RPC_URL: 'https://rpc.mock' },
    )).toThrow()
  })

  it('poker full lifecycle: 100% pot payout, zero rake, no legacy ledger pollution, exact reconciliation', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const bob = await makeUser(BOB_ADDR)
    const buyin = 1_000_000n

    const table = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: alice.id })
    const tA = await issueTicket(pool, POLICY, 'poker', table.id, alice.id)

    // Creator unpaid -> hidden from lobby, joiner blocked
    expect((await sng.listOpenSngs(pool)).some(x => x.id === table.id)).toBe(false)
    await expect(issueTicket(pool, POLICY, 'poker', table.id, bob.id)).rejects.toThrow(/creator deposit pending|full/i)

    // Unconfirmed tx (head=121, height=120, confirmations=3 -> final=119) is ignored
    const txA = makeInboundTx({ label: 'poker-a', height: 120, sender: ALICE_ADDR, amount: buyin, memo: tA.memo })
    await ingestWalletTx(pool, POLICY, txA, 121)
    expect((await pool.query('SELECT * FROM wallet_receipts')).rowCount).toBe(0)

    // Confirmed at head=122 -> held & Alice registered
    await ingestWalletTx(pool, POLICY, txA, 122)
    expect((await sng.listOpenSngs(pool)).some(x => x.id === table.id)).toBe(true)

    // Bob issues ticket and pays
    const tB = await issueTicket(pool, POLICY, 'poker', table.id, bob.id)
    const txB = makeInboundTx({ label: 'poker-b', height: 121, sender: BOB_ADDR, amount: buyin, memo: tB.memo })
    await ingestWalletTx(pool, POLICY, txB, 123)

    // Replay of Bob's tx is an idempotent no-op
    await ingestWalletTx(pool, POLICY, txB, 124)

    // Table is now starting with 2_000_000n prize pool and 0 fee
    const detail = await sng.getSng(pool, table.id)
    expect(detail!.status).toBe('starting')
    expect(detail!.prize_pool_uatom).toBe(2_000_000n)
    expect(detail!.template.fee_uatom).toBe(0n)

    // Assign seats & finish with Alice 1st, Bob 2nd
    await sng.assignSeats(pool, table.id)
    await sng.recordResults(pool, table.id, [
      { userId: alice.id, place: 1 },
      { userId: bob.id, place: 2 },
    ])

    // 100% of pot queued to Alice as prize; 0 legacy ledger entries; legacy solvency stays 0
    const { rows: payments } = await pool.query('SELECT * FROM wallet_payments')
    expect(payments).toHaveLength(1)
    expect(payments[0].ticket).toBe(tA.memo)
    expect(payments[0].kind).toBe('prize')
    expect(payments[0].amount).toBe(2_000_000n)

    const { rows: legacyRows } = await pool.query('SELECT * FROM ledger_entries')
    expect(legacyRows).toHaveLength(0)

    const totals = await walletTotals(pool)
    expect(totals).toEqual({ received: 2_000_000n, held: 0n, review: 0n, owed: 2_000_000n, paid: 0n })
    expect(balanced(totals, 2_000_000n)).toBe(true)

    const legacySol = await reconcileSolvency(pool, { getBalance: async () => 0n }, LEGACY_DEPOSIT_ADDR)
    expect(legacySol.drift).toBe(0n)
  })

  it('chess full lifecycle: win & draw 100% payouts, cancel refunds held and expires pending', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const bob = await makeUser(BOB_ADDR)
    const buyin = 500_000n

    // 1) Draw match -> each gets 500_000 back (100% pot, 0 rake)
    const { id: m1 } = await chess.createMatch(pool, alice.id, buyin, { initialTimeMs: 300_000, incrementMs: 0 }, false, { walletEscrow: true })
    const tA = await issueTicket(pool, POLICY, 'chess', m1, alice.id)
    expect((await chess.listOpenMatches(pool)).some(m => m.id === m1)).toBe(false)

    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'chess-a1', height: 120, sender: ALICE_ADDR, amount: buyin, memo: tA.memo }), 122)
    expect((await chess.listOpenMatches(pool)).some(m => m.id === m1)).toBe(true)

    const tB = await issueTicket(pool, POLICY, 'chess', m1, bob.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'chess-b1', height: 121, sender: BOB_ADDR, amount: buyin, memo: tB.memo }), 123)

    await chess.recordResult(pool, m1, 'draw', null, 'agreement')
    const { rows: drawPays } = await pool.query("SELECT ticket, kind, amount FROM wallet_payments WHERE kind='prize' ORDER BY id")
    expect(drawPays).toHaveLength(2)
    expect(drawPays.reduce((s, r) => s + BigInt(r.amount), 0n)).toBe(1_000_000n)

    // 2) Cancel open match after creator pays & joiner has pending ticket -> creator refunded, joiner late tx refunded
    const { id: m2 } = await chess.createMatch(pool, alice.id, buyin, { initialTimeMs: 300_000, incrementMs: 0 }, false, { walletEscrow: true })
    const tA2 = await issueTicket(pool, POLICY, 'chess', m2, alice.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'chess-a2', height: 122, sender: ALICE_ADDR, amount: buyin, memo: tA2.memo }), 124)
    const tB2 = await issueTicket(pool, POLICY, 'chess', m2, bob.id)

    await chess.cancelMatch(pool, m2, alice.id)
    // Late payment from Bob after cancel -> automatically refunded
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'chess-b2-late', height: 123, sender: BOB_ADDR, amount: buyin, memo: tB2.memo }), 125)

    const totals = await walletTotals(pool)
    expect(totals).toEqual({ received: 2_000_000n, held: 0n, review: 0n, owed: 2_000_000n, paid: 0n })
    expect(balanced(totals, 2_000_000n)).toBe(true)
  })

  it('inbound anomalies: duplicate send -> refund, wrong amount -> refund, foreign/multi-msg/wrong sender -> review + alert', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const buyin = 1_000_000n
    const table = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: alice.id })
    const tA = await issueTicket(pool, POLICY, 'poker', table.id, alice.id)

    // Valid payment #1 -> held
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'dup-1', height: 120, sender: ALICE_ADDR, amount: buyin, memo: tA.memo }), 122)
    // Duplicate payment #2 (different hash, same memo & sender) -> automatic refund
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'dup-2', height: 121, sender: ALICE_ADDR, amount: buyin, memo: tA.memo }), 123)
    // Wrong sender using Alice's memo -> review + alert
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'wrong-sender', height: 121, sender: BOB_ADDR, amount: buyin, memo: tA.memo }), 123)
    // Multi-message tx -> review + alert
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'multi-msg', height: 121, sender: ALICE_ADDR, amount: 100n, memo: tA.memo, extraMsg: true }), 123)
    // Unknown memo -> review + alert
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'unknown-memo', height: 121, sender: CAROL_ADDR, amount: 50_000n, memo: 'BADMEMO' }), 123)

    const totals = await walletTotals(pool)
    // received = 1M (held) + 1M (dup refund) + 1M (wrong sender review) + 200 (multi-msg unreadAmount sums 2 transfers? Actually 1 transfer of 100 in mock) + 50_000 (unknown memo review)
    expect(totals.held).toBe(1_000_000n)
    expect(totals.owed).toBe(1_000_000n)
    expect(totals.review).toBe(1_050_100n)
    expect(balanced(totals, totals.received)).toBe(true)

    const { rows: alerts } = await pool.query("SELECT reason FROM alerts WHERE reason='wallet_receipt_review'")
    expect(alerts).toHaveLength(3)
  })

  it('outbound restart & double-pay safety: commits signed bytes before broadcast, rebroadcasts same bytes, never double-pays, halts on sequence ambiguity or balance drift', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const buyin = 1_000_000n
    const table = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: alice.id })
    const tA = await issueTicket(pool, POLICY, 'poker', table.id, alice.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'restart-in', height: 120, sender: ALICE_ADDR, amount: buyin, memo: tA.memo }), 122)
    await sng.unregister(pool, table.id, alice.id)

    // 1) Crash during broadcast after signing -> attempt persisted as 'signed'
    const signerState = {
      head: 130,
      sequence: 5,
      chainTxs: new Map<string, { code: number; height: number }>(),
      broadcasts: [] as string[],
      failBroadcast: true,
      seqAtHeight: new Map<number, number>(),
    }
    const signer = createMockSigner(signerState)
    await expect(sendNextPayment(pool, signer, POLICY)).rejects.toThrow('Simulated broadcast drop')

    const { rows: attempts1 } = await pool.query('SELECT * FROM wallet_attempts')
    expect(attempts1).toHaveLength(1)
    expect(attempts1[0].status).toBe('signed')
    const firstHash = attempts1[0].hash as string

    // DB unique index prevents a second signed attempt for same payment
    await expect(
      pool.query(
        `INSERT INTO wallet_attempts(hash,payment_id,signed_tx,sequence,timeout_height) VALUES ($1,$2,$3,$4,$5)`,
        [hexHash('double-pay-attempt'), attempts1[0].payment_id, attempts1[0].signed_tx, '6', '170'],
      ),
    ).rejects.toThrow()

    // 2) Restart before timeout -> recoverPayment rebroadcasts EXACT same hash, never re-signs;
    //    CometBFT "tx already exists in cache" during mempool replay is handled idempotently.
    signerState.failBroadcast = false
    signerState.head = 135
    const noop = async () => {}
    const cacheSigner: SigningAdapter = {
      ...signer,
      async broadcastSync(txBytes) {
        signerState.broadcasts.push(txHashFromBytes(txBytes))
        throw new Error('Mempool rejected (code 19): tx already exists in cache')
      },
    }
    const readyToSignNext = await recoverPayment(pool, cacheSigner, POLICY, signerState.head, noop)
    expect(readyToSignNext).toBe(false)
    expect(signerState.broadcasts).toEqual([firstHash, firstHash])

    // 3) Included at height 136, head=137 (only 2 confirmations < 3) -> waiting
    signerState.chainTxs.set(firstHash, { code: 0, height: 136 })
    expect(await recoverPayment(pool, signer, POLICY, 137, noop)).toBe(false)

    // 4) Finalized at head=138 (confirmations=3) -> confirmed; totals reconciled with chain balance = 0
    expect(await recoverPayment(pool, signer, POLICY, 138, noop)).toBe(true)
    const totals = await walletTotals(pool)
    expect(totals).toEqual({ received: 1_000_000n, held: 0n, review: 0n, owed: 0n, paid: 1_000_000n })
    expect(balanced(totals, 0n)).toBe(true)

    // 5) Balance drift pauses signing and clears healthy_at
    const rpcDrifted = {
      getHeight: async () => 140,
      getIncomingTxs: async () => [],
      getBalanceAt: async () => 1n, // 1 uatom drift!
      sponsorReady: async () => true,
    }
    await expect(walletTick(pool, POLICY, rpcDrifted, signer)).rejects.toThrow(/differ|paused/i)
    expect(await walletReady(pool, POLICY)).toBe(false)
  })

  it('outbound expiry recovery: unchanged sequence -> expired (safe retry), changed sequence -> review (halts)', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const buyin = 500_000n
    const table = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: alice.id })
    const tA = await issueTicket(pool, POLICY, 'poker', table.id, alice.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'exp-in', height: 120, sender: ALICE_ADDR, amount: buyin, memo: tA.memo }), 122)
    await sng.unregister(pool, table.id, alice.id)

    const state = {
      head: 130,
      sequence: 9,
      chainTxs: new Map<string, { code: number; height: number }>(),
      broadcasts: [] as string[],
      seqAtHeight: new Map<number, number>([[161, 9]]), // timeout = 130 + 30 = 160; at 161 seq still 9
    }
    const signer = createMockSigner(state)
    const noop = async () => {}
    await sendNextPayment(pool, signer, POLICY)

    // After timeout (160) + confirmations (3) -> head = 163, seq unchanged -> expired!
    expect(await recoverPayment(pool, signer, POLICY, 163, noop)).toBe(true)
    const { rows: [a1] } = await pool.query('SELECT status FROM wallet_attempts')
    expect(a1.status).toBe('expired')

    // Immutability trigger blocks modifying created_at or deleting receipts/attempts
    await expect(pool.query("UPDATE wallet_attempts SET created_at = now() - interval '2 minutes'")).rejects.toThrow(/Immutable/i)

    // Re-test sequence-changed ambiguity with a fresh payment (second game)
    const table2 = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: alice.id })
    const tA2 = await issueTicket(pool, POLICY, 'poker', table2.id, alice.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'exp-in-2', height: 121, sender: ALICE_ADDR, amount: buyin, memo: tA2.memo }), 123)
    await sng.unregister(pool, table2.id, alice.id)
    state.head = 170
    state.seqAtHeight.set(201, 10) // sequence moved from 9 -> 10 without known tx hash!
    await sendNextPayment(pool, signer, POLICY)
    await expect(recoverPayment(pool, signer, POLICY, 203, noop)).rejects.toThrow(/needs review/i)
    const { rows: reviews } = await pool.query("SELECT status FROM wallet_attempts WHERE status='review'")
    expect(reviews).toHaveLength(1)
  })

  it('startHeight boundary: walletTick never scans blocks before WALLET_START_HEIGHT', async () => {
    await pool.query('TRUNCATE wallet_cursor')
    let observedAfter = -1
    const rpc = {
      getHeight: async () => 105,
      getIncomingTxs: async (after: number, _through: number, _recipient: string) => {
        observedAfter = after
        return []
      },
      getBalanceAt: async () => 0n,
      sponsorReady: async () => true,
    }
    const signer = createMockSigner({ head: 105, sequence: 0, chainTxs: new Map(), broadcasts: [] })
    await walletTick(pool, POLICY, rpc, signer)
    expect(observedAfter).toBeGreaterThanOrEqual(POLICY.startHeight - 1)
  })

  it('chess pre-sign Keplr rejection (cancelTicket) cancels unfunded ghost match immediately', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const { id: matchId } = await chess.createMatch(
      pool, alice.id, 500_000n, { initialTimeMs: 300_000, incrementMs: 0 }, false, { walletEscrow: true },
    )
    const ticket = await issueTicket(pool, POLICY, 'chess', matchId, alice.id)
    expect(await cancelTicket(pool, ticket.memo, alice.id)).toBe(true)
    expect(await chess.activeChessConflict(pool, alice.id)).toBeNull()
  })

  // ── Remaining Production Blocker Regression Guard (fails until Codex fixes) ──

  it('[BLOCKER-ESC-2] one user must not hold simultaneous pending tickets locking seats across multiple open paid tables', async () => {
    const alice = await makeUser(ALICE_ADDR)
    const bob = await makeUser(BOB_ADDR)
    const carol = await makeUser(CAROL_ADDR)
    const buyin = 1_000_000n

    const t1 = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: alice.id })
    const tA1 = await issueTicket(pool, POLICY, 'poker', t1.id, alice.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'grief-a1', height: 120, sender: ALICE_ADDR, amount: buyin, memo: tA1.memo }), 122)

    const t2 = await sng.createSngWithBuyIn(pool, buyin, { maxPlayers: 2, walletCreator: bob.id })
    const tB2 = await issueTicket(pool, POLICY, 'poker', t2.id, bob.id)
    await ingestWalletTx(pool, POLICY, makeInboundTx({ label: 'grief-b2', height: 120, sender: BOB_ADDR, amount: buyin, memo: tB2.memo }), 122)

    // Carol grabs a pending ticket on table 1 without paying
    await issueTicket(pool, POLICY, 'poker', t1.id, carol.id)
    // Carol must NOT be allowed to also grab a pending ticket locking table 2!
    await expect(issueTicket(pool, POLICY, 'poker', t2.id, carol.id)).rejects.toThrow()
  })
})
