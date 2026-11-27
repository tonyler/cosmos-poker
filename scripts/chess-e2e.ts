import { afterAll, beforeAll, expect, inject, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import WebSocket from 'ws'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../packages/api/src/app.js'
import { login, makeConfig } from '../packages/api/tests/helpers.js'
import { Gateway, silentLogger, syncChessRooms } from '@poker/gateway'
import { createSngService } from '@poker/sng'
import { createChessMatchService } from '@poker/chess-match'
import { reconcileSolvency } from '@poker/chain'

let app: FastifyInstance
let pool: pg.Pool
let redis: Redis
let gateway: Gateway | undefined
let gatewayUrl: string
const sockets = new Set<WebSocket>()
const adminToken = 'chess-test-operator'
const clock = { initialTimeMs: 60_000, incrementMs: 1_000 }

beforeAll(async () => {
  const db = inject('databaseUrl')
  const redisUrl = inject('redisUrl')
  pool = new pg.Pool({ connectionString: db })
  redis = new Redis(redisUrl)
  app = await buildApp({ ...makeConfig(db, redisUrl), ADMIN_TOKEN: adminToken })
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

async function fundedPlayer(n: number, amount = 2_000_000n) {
  const token = await login(app, n)
  const { id } = (await call(token, 'GET', '/api/me')).json<{ id: string }>()
  await pool.query(
    `INSERT INTO ledger_entries (user_id, amount_uatom, reason, idempotency_key)
     VALUES ($1, $2, 'deposit', $3),
            ((SELECT id FROM users WHERE telegram_id = 0), -$2::bigint, 'deposit', $4)`,
    [id, String(amount), 'chess-test:' + id, 'chess-test-house:' + id],
  )
  return { token, id }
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

it('plays and settles a paid chess match through the API and gateway, including a gateway restart', async () => {
  const baseline = await reconcileSolvency(pool, { getBalance: async () => 0n }, 'test')
  const creator = await fundedPlayer(8101)
  const joiner = await fundedPlayer(8102)
  const outsider = await fundedPlayer(8103, 0n)
  const invalid = await call(creator.token, 'POST', '/api/chess', { timeControl: { ...clock, incrementMs: 0.5 } })
  expect(invalid.statusCode).toBe(400)
  const created = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock })
  expect(created.statusCode).toBe(201)
  const { id } = created.json()
  const matchPath = '/api/chess/' + id
  expect((await call(joiner.token, 'GET', '/api/chess')).json()).toMatchObject([{ id, status: 'open' }])
  expect((await call(outsider.token, 'POST', matchPath + '/join')).statusCode).toBe(402)
  expect((await call(creator.token, 'POST', matchPath + '/join')).statusCode).toBe(409)

  const join = await call(joiner.token, 'POST', matchPath + '/join')
  expect(join.statusCode).toBe(200)
  const { whiteUserId } = join.json()
  expect((await call(joiner.token, 'POST', matchPath + '/join')).statusCode).toBe(200)
  expect((await call(creator.token, 'GET', '/api/me')).json()).toMatchObject({
    activeChessMatchId: id, balanceUatom: '1000000',
  })
  const solvency = { getBalance: async () => baseline.userLedgerSum + baseline.inFlightUatom + 4_000_000n }
  expect((await reconcileSolvency(pool, solvency, 'test')).drift).toBe(0n)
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
  expect((await call(white.token, 'GET', '/api/chess/results')).json()).toMatchObject([{ id, result: 'white' }])
  expect((await call(white.token, 'GET', '/api/me')).json().balanceUatom).toBe('3000000')
  expect((await call(black.token, 'GET', '/api/me')).json().balanceUatom).toBe('1000000')
  expect((await reconcileSolvency(pool, solvency, 'test')).drift).toBe(0n)
  await stopGateway()
})

it('rolls back a paid join if the room cannot be registered and allows the creator to cancel', async () => {
  const creator = await fundedPlayer(8104)
  const joiner = await fundedPlayer(8105)
  const created = await call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock })
  expect(created.statusCode).toBe(201)
  const { id } = created.json()
  const matchPath = '/api/chess/' + id
  await pool.query(
    `INSERT INTO room_registry (table_id, sng_id, table_config, game_type)
     VALUES ($1, $1, '{}', 'chess')`, [id],
  )
  expect((await call(joiner.token, 'POST', matchPath + '/join')).statusCode).toBe(500)
  expect((await call(creator.token, 'GET', matchPath)).json().status).toBe('open')
  expect((await call(creator.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')
  expect((await call(joiner.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')
  expect((await call(joiner.token, 'DELETE', matchPath)).statusCode).toBe(403)
  expect((await call(creator.token, 'DELETE', matchPath)).statusCode).toBe(200)
  await pool.query(`DELETE FROM room_registry WHERE table_id = $1`, [id])
})

it('settles a saved draw after interruption and lets an operator refund an unresolved paused match', async () => {
  const creator = await fundedPlayer(8106)
  const joiner = await fundedPlayer(8107)
  const create = () => call(creator.token, 'POST', '/api/chess', { buyInAtom: '1', timeControl: clock })
  const created = await create()
  expect(created.statusCode).toBe(201)
  const { id } = created.json()
  expect((await call(joiner.token, 'POST', `/api/chess/${id}/join`)).statusCode).toBe(200)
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
  expect((await call(creator.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')
  expect((await call(joiner.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')

  const second = await create()
  expect(second.statusCode).toBe(201)
  const secondId = second.json().id
  expect((await call(joiner.token, 'POST', `/api/chess/${secondId}/join`)).statusCode).toBe(200)
  await pool.query(`UPDATE room_registry SET status = 'needs_review' WHERE table_id = $1`, [secondId])
  expect((await call(creator.token, 'POST', `/api/admin/chess/${secondId}/refund`)).statusCode).toBe(401)
  expect((await call(adminToken, 'POST', `/api/admin/chess/${secondId}/refund`)).statusCode).toBe(200)
  expect((await call(creator.token, 'GET', `/api/chess/${secondId}`)).json()).toMatchObject({
    status: 'cancelled', roomStatus: 'cancelled',
  })
  expect((await call(creator.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')
  expect((await call(joiner.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')
})

it('starts a free match against a labeled bot and restores it after a gateway restart', async () => {
  const creator = await fundedPlayer(8108)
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
  expect((await call(creator.token, 'GET', '/api/me')).json().balanceUatom).toBe('2000000')
  const { rows: [entries] } = await pool.query(
    `SELECT count(*)::int AS total FROM ledger_entries WHERE ref_type = 'chess_match_id' AND ref_id = $1`, [id],
  )
  expect(entries.total).toBe(0)
  await stopGateway()
})
