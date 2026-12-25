import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import pg from 'pg'
import { toBech32 } from '@cosmjs/encoding'
import { assertFunded, refundWallet, settleWallet, withSerializable } from '@poker/ledger'
import { balanced, walletPolicy, walletTotals, type TxData } from '@poker/chain'
import {
  EscrowGameRegistry,
  cancelTicket,
  expireWalletGames,
  ingestWalletTx,
  issueTicket,
  pokerEscrowGame,
  chessEscrowGame,
  type EscrowGameModule,
} from '../src/wallet.js'

pg.types.setTypeParser(20, BigInt)

const addr = (seed: number) => toBech32('cosmos', new Uint8Array(20).fill(seed))
const ESCROW_ADDR = addr(91)
const SPONSOR_ADDR = addr(92)
const LEGACY_ADDR = addr(93)
const ALICE_ADDR = addr(94)
const BOB_ADDR = addr(95)

const POLICY = walletPolicy(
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
    DEPOSIT_ADDRESS: LEGACY_ADDR,
    RPC_URL: 'https://rpc.mock.local',
  },
)!

function makeTx(label: string, sender: string, amount: bigint, memo: string, height = 120): TxData {
  const hash = crypto.createHash('sha256').update(label).digest('hex').toUpperCase()
  return {
    hash,
    code: 0,
    height,
    memo,
    messages: [
      {
        typeUrl: '/cosmos.bank.v1beta1.MsgSend',
        fromAddress: sender,
        toAddress: ESCROW_ADDR,
        amount: [{ denom: 'uatom', amount: String(amount) }],
      },
    ],
    transfers: [{ recipient: ESCROW_ADDR, sender, amount: `${amount}uatom` }],
  }
}

describe('Extensible EscrowGameRegistry (plugin board game)', () => {
  let pool: pg.Pool
  let aliceId: string
  let bobId: string

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: inject('databaseUrl') })
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mock_backgammon_matches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        creator_id uuid NOT NULL REFERENCES users(id),
        joiner_id uuid REFERENCES users(id),
        buyin_uatom bigint NOT NULL CHECK (buyin_uatom > 0),
        status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','running','finished','cancelled')),
        created_at timestamptz NOT NULL DEFAULT now(),
        cancelled_at timestamptz
      )
    `)
    await pool.query(
      `INSERT INTO wallet_cursor(chain_id,denom,address,sponsor,confirmations,start_height,gas,gas_fee,height,healthy_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,125,now())
       ON CONFLICT (singleton) DO UPDATE SET
         chain_id=EXCLUDED.chain_id, denom=EXCLUDED.denom, address=EXCLUDED.address,
         sponsor=EXCLUDED.sponsor, confirmations=EXCLUDED.confirmations,
         start_height=EXCLUDED.start_height, gas=EXCLUDED.gas, gas_fee=EXCLUDED.gas_fee,
         height=125, healthy_at=now()`,
      [POLICY.chainId, POLICY.denom, POLICY.address, POLICY.sponsor, POLICY.confirmations, POLICY.startHeight, POLICY.gas, POLICY.gasFee],
    )
    const { rows: [a] } = await pool.query<{ id: string }>(
      `INSERT INTO users(wallet_address, memo_code) VALUES ($1, 'BGALIC')
       ON CONFLICT (wallet_address) DO UPDATE SET wallet_address = EXCLUDED.wallet_address RETURNING id`,
      [ALICE_ADDR],
    )
    const { rows: [b] } = await pool.query<{ id: string }>(
      `INSERT INTO users(wallet_address, memo_code) VALUES ($1, 'BGBOB1')
       ON CONFLICT (wallet_address) DO UPDATE SET wallet_address = EXCLUDED.wallet_address RETURNING id`,
      [BOB_ADDR],
    )
    aliceId = a!.id
    bobId = b!.id
  })

  afterAll(async () => {
    await pool.query('DROP TABLE IF EXISTS mock_backgammon_matches')
    await pool.end()
  })

  function buildBackgammonModule(): EscrowGameModule {
    return {
      id: 'backgammon',
      async lockGame(db, id) {
        const { rows } = await db.query(
          `SELECT creator_id AS creator, buyin_uatom AS amount, 2 AS seats, status = 'open' AS open
           FROM mock_backgammon_matches WHERE id = $1 FOR UPDATE`,
          [id],
        )
        return rows[0]
      },
      async activeConflict(db, userId, exceptId) {
        const { rows } = await db.query(
          `SELECT id FROM mock_backgammon_matches
           WHERE (creator_id = $1 OR joiner_id = $1) AND id IS DISTINCT FROM $2 AND status IN ('open','running') LIMIT 1`,
          [userId, exceptId],
        )
        return rows.length ? 'Already in a backgammon match' : null
      },
      async onSeatFunded(db, id, userId, row) {
        if (userId === row.creator) return
        await assertFunded(db, 'backgammon', id, [row.creator, userId], BigInt(row.amount))
        await db.query(`UPDATE mock_backgammon_matches SET joiner_id = $2, status = 'running' WHERE id = $1`, [id, userId])
      },
      async cancelUnfunded(db, id) {
        await db.query(
          `UPDATE mock_backgammon_matches SET status = 'cancelled', cancelled_at = now()
           WHERE id = $1 AND NOT EXISTS (
             SELECT 1 FROM wallet_tickets WHERE game_type = 'backgammon' AND game_id = $1 AND status IN ('pending','held')
           )`,
          [id],
        )
      },
      async listStaleOpenIds(p) {
        const { rows } = await p.query<{ id: string }>(
          `SELECT id FROM mock_backgammon_matches WHERE status = 'open' AND created_at < now() - interval '15 minutes'`,
        )
        return rows.map((r) => r.id)
      },
    }
  }

  it('runs a full 100%-pot / 0-rake wager lifecycle for a newly registered board game without changing escrow code', async () => {
    const registry = new EscrowGameRegistry([pokerEscrowGame, chessEscrowGame, buildBackgammonModule()])
    expect(registry.list().map((g) => g.id)).toEqual(['poker', 'chess', 'backgammon'])
    await expect(issueTicket(pool, POLICY, 'unknown-game', crypto.randomUUID(), aliceId, registry)).rejects.toThrow(/Unsupported paid game/)

    const buyin = 250_000n
    const { rows: [m1] } = await pool.query<{ id: string }>(
      `INSERT INTO mock_backgammon_matches(creator_id, buyin_uatom) VALUES ($1, $2) RETURNING id`,
      [aliceId, String(buyin)],
    )

    // Creator & joiner fund via standard escrow tickets
    const tA = await issueTicket(pool, POLICY, 'backgammon', m1!.id, aliceId, registry)
    await ingestWalletTx(pool, POLICY, makeTx(`bg-a-${m1!.id}`, ALICE_ADDR, buyin, tA.memo), 123, registry)

    const tB = await issueTicket(pool, POLICY, 'backgammon', m1!.id, bobId, registry)
    await ingestWalletTx(pool, POLICY, makeTx(`bg-b-${m1!.id}`, BOB_ADDR, buyin, tB.memo), 123, registry)

    const { rows: [running] } = await pool.query(`SELECT status, joiner_id FROM mock_backgammon_matches WHERE id = $1`, [m1!.id])
    expect(running).toEqual({ status: 'running', joiner_id: bobId })

    // Settle 100% of pot (500_000 uatom, 0 rake) to Alice
    await withSerializable(pool, async (db) => {
      await settleWallet(db, 'backgammon', m1!.id, new Map([[aliceId, buyin * 2n]]), buyin * 2n)
      await db.query(`UPDATE mock_backgammon_matches SET status = 'finished' WHERE id = $1`, [m1!.id])
    })

    const { rows: pays } = await pool.query(
      `SELECT t.user_id, p.kind, p.amount::text
       FROM wallet_payments p JOIN wallet_tickets t ON t.memo = p.ticket
       WHERE t.game_type = 'backgammon' AND t.game_id = $1`,
      [m1!.id],
    )
    expect(pays).toEqual([{ user_id: aliceId, kind: 'prize', amount: String(buyin * 2n) }])

    // Cancel & refund path + stale open expiry path
    const { rows: [m2] } = await pool.query<{ id: string }>(
      `INSERT INTO mock_backgammon_matches(creator_id, buyin_uatom) VALUES ($1, $2) RETURNING id`,
      [aliceId, String(buyin)],
    )
    const tCancel = await issueTicket(pool, POLICY, 'backgammon', m2!.id, aliceId, registry)
    expect(await cancelTicket(pool, tCancel.memo, aliceId, registry)).toBe(true)
    const { rows: [cancelled] } = await pool.query(`SELECT status FROM mock_backgammon_matches WHERE id = $1`, [m2!.id])
    expect(cancelled!.status).toBe('cancelled')

    const { rows: [m3] } = await pool.query<{ id: string }>(
      `INSERT INTO mock_backgammon_matches(creator_id, buyin_uatom, created_at)
       VALUES ($1, $2, now() - interval '20 minutes') RETURNING id`,
      [bobId, String(buyin)],
    )
    await expireWalletGames(pool, registry)
    const { rows: [expired] } = await pool.query(`SELECT status FROM mock_backgammon_matches WHERE id = $1`, [m3!.id])
    expect(expired!.status).toBe('cancelled')

    // Funded cancellation refund check
    const { rows: [m4] } = await pool.query<{ id: string }>(
      `INSERT INTO mock_backgammon_matches(creator_id, buyin_uatom) VALUES ($1, $2) RETURNING id`,
      [bobId, String(buyin)],
    )
    const tRefund = await issueTicket(pool, POLICY, 'backgammon', m4!.id, bobId, registry)
    await ingestWalletTx(pool, POLICY, makeTx(`bg-ref-${m4!.id}`, BOB_ADDR, buyin, tRefund.memo), 123, registry)
    await withSerializable(pool, async (db) => {
      await refundWallet(db, 'backgammon', m4!.id)
      await db.query(`UPDATE mock_backgammon_matches SET status = 'cancelled' WHERE id = $1`, [m4!.id])
    })

    const totals = await walletTotals(pool)
    // Total received in this isolated test = 3 * buyin (m1 Alice, m1 Bob, m4 Bob), paid = 0 (unbroadcast)
    expect(balanced(totals, totals.received - totals.paid)).toBe(true)
  })
})
