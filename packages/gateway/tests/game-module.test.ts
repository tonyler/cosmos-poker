import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import WebSocket from 'ws'
import * as auth from '@poker/auth'
import * as ledger from '@poker/ledger'
import { Gateway, silentLogger, type GameRoom, type GatewayGameModule } from '../src/index.js'
import type { SngService } from '../src/types.js'

const noopSng: SngService = {
  markEliminated: async () => {},
  recordResults: async () => {},
  recordEarlyEnd: async () => {},
  cancelSng: async () => {},
  completeRoom: async () => {},
  failRoom: async () => {},
}

function waitForMsg(ws: WebSocket, predicate: (m: Record<string, unknown>) => boolean, timeout = 5_000) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting for message')), timeout)
    const handler = (raw: Buffer | string) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>
      if (predicate(msg)) {
        clearTimeout(t)
        ws.off('message', handler)
        resolve(msg)
      }
    }
    ws.on('message', handler)
  })
}

describe('Gateway pluggable GatewayGameModule', () => {
  let pool: pg.Pool
  let redis: Redis
  let userId: string
  let token: string

  beforeAll(async () => {
    const dbUrl = inject('databaseUrl')
    const redisUrl = inject('redisUrl')
    pool = new pg.Pool({ connectionString: dbUrl })
    redis = new Redis(redisUrl)
    ledger.init({ connectionString: dbUrl })
    auth.initRedis(redisUrl)
    const user = await ledger.createUser(9_991_234n)
    userId = user.id
    token = (await auth.createSession(userId)).token
  })

  afterAll(async () => {
    await auth.closeRedis()
    await ledger.close()
    await redis.quit()
    await pool.end()
  })

  it('auto-joins participants on auth, routes module messages, syncs rooms, and cleans up on close', async () => {
    const received: Array<{ userId: string; msg: Record<string, unknown> }> = []
    const stopped = vi.fn(async () => {})
    const left = vi.fn()
    const synced = vi.fn(async () => {})

    const mockRoom: GameRoom = {
      id: 'bg-room-1',
      isParticipant: (uid) => uid === userId,
      join: (_uid, ws) => {
        ws.send(JSON.stringify({ type: 'backgammon_state', matchId: 'bg-room-1' }))
      },
      leave: (uid, ws) => left(uid, ws),
      stop: stopped,
      destroy: () => {},
    }

    const backgammonModule: GatewayGameModule = {
      id: 'backgammon',
      messageTypes: ['backgammon_move'],
      getRooms: () => [mockRoom],
      handleMessage: (uid, ws, msg) => {
        received.push({ userId: uid, msg })
        ws.send(JSON.stringify({ type: 'backgammon_ack', roll: msg.roll }))
      },
      syncRooms: synced,
    }

    const gateway = new Gateway({
      pool,
      redis,
      sngService: noopSng,
      gameModules: [backgammonModule],
      log: silentLogger,
      port: 0,
    })

    // Rejects core message shadowing & duplicate module ids
    expect(() =>
      gateway.registerGameModule({
        id: 'backgammon',
        messageTypes: ['bg_other'],
        getRooms: () => [],
        handleMessage: () => {},
      }),
    ).toThrow(/already registered/)
    expect(() =>
      gateway.registerGameModule({
        id: 'checkers',
        messageTypes: ['action'],
        getRooms: () => [],
        handleMessage: () => {},
      }),
    ).toThrow(/already claimed/)

    await new Promise<void>((r) => gateway.wss.once('listening', r))
    const url = `ws://127.0.0.1:${(gateway.wss.address() as AddressInfo).port}`

    const ws = new WebSocket(url)
    await new Promise<void>((r) => ws.once('open', r))

    const stateP = waitForMsg(ws, (m) => m.type === 'backgammon_state')
    ws.send(JSON.stringify({ type: 'auth', token }))
    expect(await stateP).toEqual({ type: 'backgammon_state', matchId: 'bg-room-1' })

    const ackP = waitForMsg(ws, (m) => m.type === 'backgammon_ack')
    ws.send(JSON.stringify({ type: 'backgammon_move', matchId: 'bg-room-1', roll: [6, 5] }))
    expect(await ackP).toEqual({ type: 'backgammon_ack', roll: [6, 5] })
    expect(received).toHaveLength(1)
    expect(received[0]!.userId).toBe(userId)

    await gateway.syncGameModules(true)
    expect(synced).toHaveBeenCalledWith(expect.objectContaining({ startup: true }))

    ws.close()
    await expect.poll(() => left.mock.calls.length).toBeGreaterThanOrEqual(1)

    await gateway.close()
    expect(stopped).toHaveBeenCalledTimes(1)
  })
})
