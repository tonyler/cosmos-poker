import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, inject, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import WebSocket from 'ws'
import type { FastifyInstance } from 'fastify'
import { toBech32 } from '@cosmjs/encoding'
import { buildApp } from '../packages/api/src/app.js'
import { ingestWalletTx } from '../packages/api/src/wallet.js'
import { login, makeConfig, testWallet } from '../packages/api/tests/helpers.js'
import { Gateway, silentLogger, syncChessRooms } from '@poker/gateway'
import { createSngService } from '@poker/sng'
import { createChessMatchService } from '@poker/chess-match'
import { balanced, walletPolicy, walletTotals, type TxData, type WalletPolicy } from '@poker/chain'

let app: FastifyInstance
let pool: pg.Pool
let redis: Redis
let gateway: Gateway | undefined
let gatewayUrl: string
const sockets = new Set<WebSocket>()
const adminToken = 'chess-test-operator-0000000000000000'
const clock = { initialTimeMs: 60_000, incrementMs: 1_000 }

const ESCROW_ADDR = toBech32('cosmos', new Uint8Array(20).fill(61))
const SPONSOR_ADDR = toBech32('cosmos', new Uint8Array(20).fill(62))
const LEGACY_ADDR = toBech32('cosmos', new Uint8Array(20).fill(63))

const WALLET_POLICY: WalletPolicy = walletPolicy(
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
    RPC_URL: 'https://rpc.chess-e2e.invalid',
  },
)!

function makeInboundTx(label: string, sender: string, amount: bigint, memo: string, height = 120): TxData {
  return {
    hash: crypto.createHash('sha256').update(label).digest('hex').toUpperCase(),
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

beforeAll(async () => {
  const db = inject('databaseUrl')
  const redisUrl = inject('redisUrl')
  pool = new pg.Pool({ connectionString: db })
  pg.types.setTypeParser(20, (v: string) => BigInt(v))
  redis = new Redis(redisUrl)
  await pool.query(
    `INSERT INTO wallet_cursor(chain_id,denom,address,sponsor,confirmations,start_height,gas,gas_fee,height,healthy_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,125,now())
     ON CONFLICT (singleton) DO UPDATE SET
       chain_id=EXCLUDED.chain_id, denom=EXCLUDED.denom, address=EXCLUDED.address,
       sponsor=EXCLUDED.sponsor, confirmations=EXCLUDED.confirmations,
       start_height=EXCLUDED.start_height, gas=EXCLUDED.gas, gas_fee=EXCLUDED.gas_fee,
       height=125, healthy_at=now()`,
    [
      WALLET_POLICY.chainId, WALLET_POLICY.denom, WALLET_POLICY.address, WALLET_POLICY.sponsor,
      WALLET_POLICY.confirmations, WALLET_POLICY.startHeight, WALLET_POLICY.gas, WALLET_POLICY.gasFee,
    ],
  )
  app = await buildApp({ ...makeConfig(db, redisUrl), ADMIN_TOKEN: adminToken, walletPolicy: WALLET_POLICY })
  await app.ready()
})

afterAll(async () => {
  await stopGateway()
  await app.close()
  await redis.quit()
  await pool.end()
})

async function startGateway() {
  const service = createChessMatchService(pool)
  gateway = new Gateway({ pool, redis, sngService: createSngService(pool), chessMatchService: service, log: silentLogger, port: 0 })
  await new Promise<void>(resolve => gateway!.wss.once('listening', resolve))
  gatewayUrl = 'ws://127.0.0.1:' + (gateway.wss.address() as AddressInfo).port
  await syncChessRooms(pool, redis, service, silentLogger, gateway, true)
}

async function stopGateway() {
  for (const ws of sockets) ws.terminate()
  sockets.clear()
  await gateway?.close()
  gateway = undefined
}

async function call(token: string, method: 'POST' | 'GET' | 'DELETE', url: string, payload?: object) {
  return app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + token } })
}

async function player(n: number) {
  const token = await login(app, n)
  const { id } = (await call(token, 'GET', '/api/me')).json<{ id: string }>()
  const { address } = await testWallet(n)
  return { token, id, address }
}

async function connect(token: string) {
  const ws = new WebSocket(gatewayUrl)
  const frames: Array<{ type: string; matchId?: string; view?: {
    color: string; botMatch: boolean; legalMoves: string[]; result: string | null; clocks: { white: number }; moves: { uci: string }[]
  } }> = []
  ws.on('message', raw => frames.push(JSON.parse(raw.toString())))
  sockets.add(ws)
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  const send = (msg: object) => ws.send(JSON.stringify(msg))
  send({ type: 'auth', token })
  await expect.poll(() => frames.some(frame => frame.type === 'ready')).toBe(true)
  return { frames, send }
}

async function matchPayments(matchId: string) {
  const { rows } = await pool.query<{ user_id: string; kind: string; amount: bigint }>(
    `SELECT t.user_id, p.kind, p.amount
     FROM wallet_payments p JOIN wallet_tickets t ON t.memo = p.ticket
     WHERE t.game_type = 'chess' AND t.game_id = $1
     ORDER BY t.user_id, p.id`,
    [matchId],
  )
  return rows
}

it('plays and settles a paid wallet-escrow chess match through the API and gateway, including a gateway restart', async () => {
  const creator = await player(8101)
  const joiner = await player(8102)
  const outsider = await player(8103)

  const invalid = await call(creator.token, 'POST', '/api/chess', { timeControl: { ...clock, incrementMs: 0.5 } })
  expect(invalid.statusCode).toBe(400)

  const created = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock })
  expect(created.statusCode).toBe(201)
  const { id, ticket: creatorTicket } = created.json()
  const matchPath = '/api/chess/' + id

  // Creator funds their seat via verified deposit
  await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`chess-c-${id}`, creator.address, 1_000_000n, creatorTicket.memo), 123)

  expect((await call(joiner.token, 'GET', '/api/chess')).json()).toMatchObject([expect.objectContaining({ id, status: 'open' })])
  expect((await call(creator.token, 'POST', matchPath + '/join')).statusCode).toBe(409)

  // Joiner requests ticket (202) and funds via verified deposit -> match starts
  const join = await call(joiner.token, 'POST', matchPath + '/join')
  expect(join.statusCode).toBe(202)
  const { ticket: joinerTicket } = join.json()
  await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`chess-j-${id}`, joiner.address, 1_000_000n, joinerTicket.memo), 123)

  const started = (await call(creator.token, 'GET', matchPath)).json()
  expect(started).toMatchObject({ status: 'running', prizePoolUatom: '2000000' })
  const { whiteUserId } = started
  expect((await call(creator.token, 'GET', '/api/me')).json()).toMatchObject({ activeChessMatchId: id })
  expect((await call(adminToken, 'GET', '/api/admin/overview')).json()).toMatchObject({
    chess: [expect.objectContaining({ id, room_status: 'running' })],
  })

  const [white, black] = creator.id === whiteUserId ? [creator, joiner] : [joiner, creator]
  await startGateway()
  const firstWhite = await connect(white.token)
  const observer = await connect(outsider.token)
  await expect.poll(() => firstWhite.frames.some(frame => frame.type === 'chess_state')).toBe(true)
  expect(observer.frames.some(frame => frame.type === 'chess_state')).toBe(false)
  firstWhite.send({ type: 'chess_move', matchId: id, from: 'e2', to: 'e4' })
  await expect.poll(() => firstWhite.frames.at(-1)?.view?.moves.at(-1)?.uci).toBe('e2e4')

  await stopGateway()
  await startGateway()
  const reconnected = await connect(white.token)
  const blackSocket = await connect(black.token)
  await expect.poll(() => reconnected.frames.at(-1)?.view?.moves.at(-1)?.uci).toBe('e2e4')
  blackSocket.send({ type: 'chess_resign', matchId: id })
  await expect.poll(() => reconnected.frames.at(-1)?.view?.result).toBe('white')

  expect((await call(white.token, 'GET', matchPath)).json()).toMatchObject({
    status: 'finished', result: 'white', winnerId: white.id, resultReason: 'resignation',
  })
  const history = await call(black.token, 'GET', matchPath + '/moves')
  expect(history.json()).toMatchObject({ result: 'white', pgn: expect.stringContaining('1. e4 1-0') })
  expect((await call(outsider.token, 'GET', matchPath + '/moves')).statusCode).toBe(403)
  expect((await call(white.token, 'GET', '/api/chess/results')).json()).toMatchObject([expect.objectContaining({ id, result: 'white' })])

  // Winner receives 100% of pot (2_000_000 uatom, 0 rake) via wallet_payments
  expect(await matchPayments(id)).toEqual([{ user_id: white.id, kind: 'prize', amount: 2_000_000n }])
  const totals = await walletTotals(pool)
  expect(balanced(totals, totals.received - totals.paid)).toBe(true)
  await stopGateway()
})

it('cancels an open funded paid match and refunds the creator in full (non-creator forbidden)', async () => {
  const creator = await player(8104)
  const joiner = await player(8105)
  const created = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock })
  expect(created.statusCode).toBe(201)
  const { id, ticket: creatorTicket } = created.json()
  const matchPath = '/api/chess/' + id

  await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`chess-can-${id}`, creator.address, 1_000_000n, creatorTicket.memo), 123)

  expect((await call(joiner.token, 'DELETE', matchPath)).statusCode).toBe(403)
  expect((await call(creator.token, 'DELETE', matchPath)).statusCode).toBe(200)
  expect(await matchPayments(id)).toEqual([{ user_id: creator.id, kind: 'refund', amount: 1_000_000n }])

  const totals = await walletTotals(pool)
  expect(balanced(totals, totals.received - totals.paid)).toBe(true)
})

it('settles a saved draw after interruption (50/50 split) and lets an operator refund an unresolved paused match', async () => {
  const creator = await player(8106)
  const joiner = await player(8107)

  const createAndFund = async (tag: string) => {
    const created = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock })
    expect(created.statusCode).toBe(201)
    const { id, ticket: t1 } = created.json()
    await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`${tag}-c-${id}`, creator.address, 1_000_000n, t1.memo), 123)
    const joined = await call(joiner.token, 'POST', `/api/chess/${id}/join`)
    expect(joined.statusCode).toBe(202)
    await ingestWalletTx(pool, WALLET_POLICY, makeInboundTx(`${tag}-j-${id}`, joiner.address, 1_000_000n, joined.json().ticket.memo), 123)
    return id as string
  }

  const id = await createAndFund('draw')
  await pool.query(
    `INSERT INTO chess_histories (match_id, pgn, result) VALUES ($1, '1/2-1/2', $2)`,
    [id, JSON.stringify({ winner: 'draw', reason: 'draw_agreement' })],
  )
  await pool.query(`UPDATE room_registry SET status = 'needs_review' WHERE table_id = $1`, [id])
  expect((await call(adminToken, 'POST', `/api/admin/chess/${id}/refund`)).statusCode).toBe(409)
  expect((await call(adminToken, 'POST', `/api/admin/chess/${id}/retry`)).statusCode).toBe(200)
  await startGateway()
  expect((await call(creator.token, 'GET', `/api/chess/${id}`)).json()).toMatchObject({
    status: 'finished', result: 'draw', resultReason: 'draw_agreement', roomStatus: 'finished',
  })
  await stopGateway()
  await startGateway()
  await stopGateway()

  const drawPays = await matchPayments(id)
  expect(drawPays).toHaveLength(2)
  expect(drawPays.every(p => p.kind === 'prize' && p.amount === 1_000_000n)).toBe(true)

  const secondId = await createAndFund('refund')
  await pool.query(`UPDATE room_registry SET status = 'needs_review' WHERE table_id = $1`, [secondId])
  expect((await call(creator.token, 'POST', `/api/admin/chess/${secondId}/refund`)).statusCode).toBe(401)
  expect((await call(adminToken, 'POST', `/api/admin/chess/${secondId}/refund`)).statusCode).toBe(200)
  expect((await call(creator.token, 'GET', `/api/chess/${secondId}`)).json()).toMatchObject({
    status: 'cancelled', roomStatus: 'cancelled',
  })

  const refundPays = await matchPayments(secondId)
  expect(refundPays).toHaveLength(2)
  expect(refundPays.every(p => p.kind === 'refund' && p.amount === 1_000_000n)).toBe(true)

  const totals = await walletTotals(pool)
  expect(balanced(totals, totals.received - totals.paid)).toBe(true)
})

it('starts a free match against a labeled bot and restores it after a gateway restart', async () => {
  const creator = await player(8108)
  const paid = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock, addBot: true })
  expect(paid.statusCode).toBe(400)
  expect(paid.json().code).toBe('BOT_MATCH_MUST_BE_FREE')

  const created = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '0', timeControl: clock, addBot: true })
  expect(created.statusCode).toBe(201)
  const { id, joinerId } = created.json()
  const matchPath = '/api/chess/' + id
  expect(created.json()).toMatchObject({ status: 'running', botMatch: true, prizePoolUatom: '0' })
  expect((await call(creator.token, 'GET', matchPath)).json().playerNames[joinerId]).toBe('Chess bot')
  expect((await call(creator.token, 'GET', '/api/chess')).json()).not.toContainEqual(expect.objectContaining({ id }))

  await startGateway()
  const socket = await connect(creator.token)
  await expect.poll(() => socket.frames.at(-1)?.view?.legalMoves.length ?? 0).toBeGreaterThan(0)
  const view = socket.frames.at(-1)!.view!
  expect(view.botMatch).toBe(true)
  const move = view.legalMoves[0]!
  socket.send({ type: 'chess_move', matchId: id, from: move.slice(0, 2), to: move.slice(2, 4) })
  const expectedMoves = view.moves.length + 2
  await expect.poll(() => socket.frames.at(-1)?.view?.moves.length, { timeout: 8_000 }).toBe(expectedMoves)
  await stopGateway()

  await startGateway()
  const resumed = await connect(creator.token)
  await expect.poll(() => resumed.frames.at(-1)?.view?.moves.length).toBe(expectedMoves)
  resumed.send({ type: 'chess_resign', matchId: id })
  await expect.poll(() => (resumed.frames.at(-1)?.view?.result ?? '')).toMatch(/white|black/)

  const { rows: [entries] } = await pool.query(
    `SELECT count(*)::int AS total FROM ledger_entries WHERE ref_type = 'chess_match_id' AND ref_id = $1`, [id],
  )
  expect(entries.total).toBe(0)
  await stopGateway()
})
