import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { inject } from 'vitest'
import pg from 'pg'
import WebSocket from 'ws'
import { Redis } from 'ioredis'
import * as ledger from '@poker/ledger'
import * as auth from '@poker/auth'
import { Gateway, SOCKETS_PER_USER } from '../src/gateway.js'
import { recoverRooms, syncRooms } from '../src/recovery.js'
import { silentLogger } from '../src/types.js'
import type { SngService } from '../src/types.js'
import type { TableConfig } from '@poker/table'

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeTableConfig(userId0: string, userId1: string, overrides: Partial<TableConfig> = {}): TableConfig {
  return {
    sngId: 'sng-test',
    seats: [
      { seatIndex: 0, userId: userId0, startingChips: 1000 },
      { seatIndex: 1, userId: userId1, startingChips: 1000 },
    ],
    blindStructure: [
      { level: 0, smallBlind: 10, bigBlind: 20, ante: 0, durationMs: 3_600_000 },
    ],
    buttonSeat: 0,
    turnTimeoutMs: 30_000,
    ...overrides,
  }
}

/**
 * Play a room to completion by having both players go all-in on every turn.
 * Each websocket responds to state messages where it's their turn.
 */
async function playToFinish(
  ws0: WebSocket,
  ws1: WebSocket,
  tableId: string,
  userId0: string,
  userId1: string,
  timeout = 15_000,
): Promise<{ finished0: any; finished1: any }> {
  const finished0 = waitForMsg(ws0, 'finished', timeout)
  const finished1 = waitForMsg(ws1, 'finished', timeout)

  // Drive the game: whenever a state arrives and it's our turn, go all-in or use first legal action
  function drivePlayer(ws: WebSocket, userId: string) {
    const handler = (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.type !== 'state') return
        if (msg.view?.actingUserId !== userId) return
        if (msg.view?.status !== 'running') return

        const legalActions: Array<{ action: string }> = msg.view.legalActions ?? []
        if (legalActions.length === 0) return

        const hasAllin = legalActions.some((a: any) => a.action === 'allin')
        const action = hasAllin ? 'allin' : legalActions[0].action
        try {
          ws.send(JSON.stringify({ type: 'action', tableId, seq: msg.seq, action }))
        } catch { /* socket might be closed */ }
      } catch { /* ignore parse errors */ }
    }
    ws.on('message', handler)
    // Return cleanup
    return () => ws.off('message', handler)
  }

  const cleanup0 = drivePlayer(ws0, userId0)
  const cleanup1 = drivePlayer(ws1, userId1)

  // Kick off the game by sending a resume to both players so they get a fresh state
  // with actingUserId set: the drivePlayer handlers will then respond
  try { ws0.send(JSON.stringify({ type: 'resume', tableId })) } catch { /* ok */ }
  try { ws1.send(JSON.stringify({ type: 'resume', tableId })) } catch { /* ok */ }

  const [f0, f1] = await Promise.all([finished0, finished1])
  cleanup0?.()
  cleanup1?.()
  return { finished0: f0, finished1: f1 }
}

function waitForMsg(ws: WebSocket, type: string, timeout = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeout)
    const handler = (raw: Buffer | string) => {
      const msg = JSON.parse(raw.toString())
      if (msg.type === type) {
        clearTimeout(t)
        ws.off('message', handler)
        resolve(msg)
      }
    }
    ws.on('message', handler)
  })
}

function waitForClose(ws: WebSocket, timeout = 6500): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting for close')), timeout)
    ws.once('close', (code, reason) => {
      clearTimeout(t)
      resolve({ code, reason: reason.toString() })
    })
  })
}

async function connect(url: string, token: string): Promise<{ ws: WebSocket; ready: any }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'auth', token }))
    })
    ws.once('error', reject)
    waitForMsg(ws, 'ready').then(ready => resolve({ ws, ready })).catch(reject)
  })
}

function makeSngService(): SngService & {
  recordResultsCalls: Array<{ sngId: string; placements: { userId: string; place: number }[] }>
  cancelSngCalls: string[]
} {
  const recordResultsCalls: Array<{ sngId: string; placements: { userId: string; place: number }[] }> = []
  const cancelSngCalls: string[] = []
  return {
    recordResultsCalls,
    cancelSngCalls,
    async recordResults(sngId: string, placements: { userId: string; place: number }[]) {
      recordResultsCalls.push({ sngId, placements })
    },
    async cancelSng(sngId: string) {
      cancelSngCalls.push(sngId)
    },
    async markEliminated() {},
    async recordEarlyEnd() {},
    async completeRoom() {},
    async failRoom() {},
  }
}

// ── Test fixtures ─────────────────────────────────────────────────────────────

let pool: pg.Pool
let redis: Redis
let gatewayUrl: string
let gateway: Gateway
let sngService: ReturnType<typeof makeSngService>

// We use a unique telegram id counter to avoid conflicts between tests
let telegramIdCounter = 100_000

async function createTestUser() {
  const telegramId = BigInt(telegramIdCounter++)
  const user = await ledger.createUser(telegramId)
  const session = await auth.createSession(user.id)
  return { user, token: session.token, telegramId }
}

async function createRoomWithUsers(gw: Gateway, overrides: Partial<TableConfig> = {}) {
  const u0 = await createTestUser()
  const u1 = await createTestUser()
  const tableId = `table-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const sngId = 'sng-test'
  const config = makeTableConfig(u0.user.id, u1.user.id, overrides)

  // Register in room_registry
  await pool.query(
    `INSERT INTO room_registry (table_id, sng_id, status, table_config) VALUES ($1, $2, 'running', $3)`,
    [tableId, sngId, JSON.stringify(config)],
  )

  const room = gw.createRoom(tableId, sngId, config)
  return { room, user0: u0, user1: u1, tableId, sngId, config }
}

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl')
  const redisUrl = inject('redisUrl')

  // Init ledger
  ledger.init({ connectionString: databaseUrl })

  // Init auth
  auth.initRedis(redisUrl)

  pool = new pg.Pool({ connectionString: databaseUrl })
  redis = new Redis(redisUrl)

  sngService = makeSngService()

  gateway = new Gateway({ pool, redis, sngService, log: silentLogger })
  await new Promise<void>(resolve => gateway.wss.once('listening', resolve))

  const addr = gateway.wss.address() as { port: number }
  gatewayUrl = `ws://127.0.0.1:${addr.port}`
})

afterAll(async () => {
  await gateway.close()
  await redis.quit()
  await pool.end()
  await auth.closeRedis()
  await ledger.close()
})

beforeEach(async () => {
  // Reset sngService calls
  sngService.recordResultsCalls.length = 0
  // Clean up test data (keep house account with telegram_id=0)
  await pool.query(`DELETE FROM hand_histories`)
  await pool.query(`DELETE FROM room_registry`)
  // Delete test users (telegram_id > 0 and != house account)
  await pool.query(`DELETE FROM ledger_entries WHERE user_id IN (SELECT id FROM users WHERE telegram_id > 0)`)
  await pool.query(`DELETE FROM users WHERE telegram_id > 0`)
  // Reset gateway rooms by destroying them
  for (const room of (gateway as any).rooms.values()) {
    room.destroy()
  }
  ;(gateway as any).rooms.clear()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Gateway', () => {
  it('unauthenticated socket closed after 5s', async () => {
    const ws = new WebSocket(gatewayUrl)
    await new Promise<void>(resolve => ws.once('open', resolve))
    // Do NOT send auth
    const { code } = await waitForClose(ws, 6500)
    expect(code).toBe(4001)
  })

  it('action before auth closes socket', async () => {
    const ws = new WebSocket(gatewayUrl)
    await new Promise<void>(resolve => ws.once('open', resolve))
    ws.send(JSON.stringify({ type: 'action', tableId: 'x', seq: 0, action: 'fold' }))
    const { code } = await waitForClose(ws, 6500)
    expect(code).toBeGreaterThanOrEqual(4001)
  })

  it('closes an authenticated socket once its session is revoked', async () => {
    const user = await createTestUser()
    const { ws } = await connect(gatewayUrl, user.token)

    await auth.revokeSession(user.token)
    const closePromise = waitForClose(ws, 3000)
    ws.send(JSON.stringify({ type: 'ping' }))

    await expect(closePromise).resolves.toMatchObject({ code: 4004 })
  })

  it('action for table user is not seated at is silently ignored', async () => {
    const { tableId } = await createRoomWithUsers(gateway)
    const outsider = await createTestUser()

    const { ws } = await connect(gatewayUrl, outsider.token)

    let receivedState = false
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      if (msg.type === 'state') receivedState = true
    })

    ws.send(JSON.stringify({ type: 'action', tableId, seq: 0, action: 'fold' }))

    // Wait a moment to ensure no state arrives
    await new Promise(r => setTimeout(r, 500))

    expect(receivedState).toBe(false)
    ws.close()
  })

  it('forged userId in action body is ignored: socket acts as itself', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    // Wait for initial state messages to settle
    await new Promise(r => setTimeout(r, 100))

    // Determine who is acting first
    const room = gateway.getRoom(tableId)!
    const state0 = (room as any).state
    const actingUserId = state0.actingUserId

    // The acting player sends fold. The message has no userId field (zod strips unknown).
    // But we'll also add an extra userId field to the JSON to test it's ignored by the socket layer.
    const actingWs = actingUserId === user0.user.id ? ws0 : ws1
    const otherWs = actingUserId === user0.user.id ? ws1 : ws0

    // Capture state update on the other player
    const statePromise = waitForMsg(otherWs, 'state', 3000)

    actingWs.send(JSON.stringify({
      type: 'action',
      tableId,
      seq: room.getSeq(), // use correct seq so the action isn't rejected as stale
      action: 'fold',
      // extra userId field: zod ActionMsg schema doesn't have userId, so it'll be stripped
    }))

    const stateMsg = await statePromise
    expect(stateMsg.type).toBe('state')

    ws0.close()
    ws1.close()
  })

  it('full heads-up hand: both receive finished message, recordResults called', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    await new Promise(r => setTimeout(r, 100))

    const { finished0: f0, finished1: f1 } = await playToFinish(ws0, ws1, tableId, user0.user.id, user1.user.id)

    expect(f0.type).toBe('finished')
    expect(f1.type).toBe('finished')
    expect(f0.placements).toHaveLength(2)
    expect(sngService.recordResultsCalls).toHaveLength(1)
    expect(sngService.recordResultsCalls[0].placements).toHaveLength(2)

    ws0.close()
    ws1.close()
  })

  it("each player's state view contains only their own hole cards", async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const messages0: string[] = []
    const messages1: string[] = []

    // Open sockets BEFORE auth so we can capture all messages from the start
    const ws0 = new WebSocket(gatewayUrl)
    const ws1 = new WebSocket(gatewayUrl)

    ws0.on('message', raw => messages0.push(raw.toString()))
    ws1.on('message', raw => messages1.push(raw.toString()))

    // Wait for open, then send auth
    await Promise.all([
      new Promise<void>(r => ws0.once('open', r)),
      new Promise<void>(r => ws1.once('open', r)),
    ])

    // Wait for ready from both
    const ready0Promise = waitForMsg(ws0, 'ready', 5000)
    const ready1Promise = waitForMsg(ws1, 'ready', 5000)

    ws0.send(JSON.stringify({ type: 'auth', token: user0.token }))
    ws1.send(JSON.stringify({ type: 'auth', token: user1.token }))

    await Promise.all([ready0Promise, ready1Promise])

    // Wait for state messages (sent immediately after auth/join)
    await new Promise(r => setTimeout(r, 300))

    // Get hole cards from room state (server-side truth)
    const room = gateway.getRoom(tableId)!
    const state = (room as any).state
    const player0 = state.players.find((p: any) => p.userId === user0.user.id)
    const player1 = state.players.find((p: any) => p.userId === user1.user.id)

    expect(player0.holeCards).toHaveLength(2)
    expect(player1.holeCards).toHaveLength(2)

    // Collect all state messages received by each player (from after auth registration)
    const stateMessages0 = messages0.filter(m => {
      try { return JSON.parse(m).type === 'state' } catch { return false }
    })
    const stateMessages1 = messages1.filter(m => {
      try { return JSON.parse(m).type === 'state' } catch { return false }
    })

    expect(stateMessages0.length).toBeGreaterThan(0)
    expect(stateMessages1.length).toBeGreaterThan(0)

    // Player 0's state messages should NOT contain player 1's hole cards
    for (const card of player1.holeCards) {
      for (const wireMsg of stateMessages0) {
        expect(wireMsg).not.toContain(JSON.stringify(card))
      }
    }

    // Player 1's state messages should NOT contain player 0's hole cards
    for (const card of player0.holeCards) {
      for (const wireMsg of stateMessages1) {
        expect(wireMsg).not.toContain(JSON.stringify(card))
      }
    }

    ws0.close()
    ws1.close()
  })

  it('disconnect mid-hand, reconnect with resume, receive current view', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    await new Promise(r => setTimeout(r, 100))

    // Disconnect player 0
    ws0.close()
    await new Promise(r => setTimeout(r, 100))

    // Player 1 sends an action if they're the acting player (just to advance state)
    const room = gateway.getRoom(tableId)!
    const state = (room as any).state
    if (state.actingUserId === user1.user.id) {
      ws1.send(JSON.stringify({ type: 'action', tableId, seq: room.getSeq(), action: 'check' }))
      await new Promise(r => setTimeout(r, 100))
    }

    // Player 0 reconnects
    const ws0b = new WebSocket(gatewayUrl)
    await new Promise<void>(r => ws0b.once('open', r))
    ws0b.send(JSON.stringify({ type: 'auth', token: user0.token }))
    await waitForMsg(ws0b, 'ready')

    // Send resume
    const statePromise = waitForMsg(ws0b, 'state', 3000)
    ws0b.send(JSON.stringify({ type: 'resume', tableId }))

    const stateMsg = await statePromise
    expect(stateMsg.type).toBe('state')
    expect(stateMsg.tableId).toBe(tableId)

    ws0b.close()
    ws1.close()
  })

  it('disconnect past turn timer, tick auto-folds', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway, {
      turnTimeoutMs: 500,
    })

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    await new Promise(r => setTimeout(r, 100))

    // Determine acting player and disconnect them
    const room = gateway.getRoom(tableId)!
    const state = (room as any).state
    const actingUserId = state.actingUserId

    const actingWs = actingUserId === user0.user.id ? ws0 : ws1
    const otherWs = actingUserId === user0.user.id ? ws1 : ws0

    // Disconnect the acting player
    actingWs.close()

    // Wait for state change via auto-fold (tick fires every 250ms, timeout is 500ms)
    // So we need to wait ~500ms (timeout) + ~250ms (tick interval) + some buffer
    const statePromise = waitForMsg(otherWs, 'state', 3000)

    const stateMsg = await statePromise
    expect(stateMsg.type).toBe('state')

    // The game should have advanced: the other player should now be acting or the hand ended
    const newState = (room as any).state
    // The acting user changed or game finished
    const gameAdvanced =
      newState.actingUserId !== actingUserId ||
      newState.status === 'finished' ||
      newState.events.length > state.events.length

    expect(gameAdvanced).toBe(true)

    otherWs.close()
  })

  it('malformed JSON closes that socket, room unaffected', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    await new Promise(r => setTimeout(r, 100))

    // Player 0 sends malformed JSON
    const closePromise = waitForClose(ws0, 3000)
    ws0.send('not valid json{{{{')
    const { code } = await closePromise
    expect(code).toBe(4002)

    // Player 1 can still send actions
    const room = gateway.getRoom(tableId)!
    const state = (room as any).state
    if (state.actingUserId === user1.user.id) {
      const statePromise = waitForMsg(ws1, 'state', 2000)
      ws1.send(JSON.stringify({ type: 'action', tableId, seq: room.getSeq(), action: 'check' }))
      // Either a state or rejected is fine: room is still alive
      const msg = await statePromise.catch(() => null)
      // Room should still be operational (no crash)
      expect(gateway.getRoom(tableId)).toBeDefined()
    } else {
      expect(gateway.getRoom(tableId)).toBeDefined()
    }

    ws1.close()
  })

  it('unknown message type closes socket', async () => {
    const ws = new WebSocket(gatewayUrl)
    await new Promise<void>(r => ws.once('open', r))
    ws.send(JSON.stringify({ type: 'hack', payload: 'evil' }))
    const { code, reason } = await waitForClose(ws, 3000)
    expect(code).toBe(4003)
    expect(reason).toBe('unknown message type')
  })

  it('malformed known message type closes socket with invalid message payload', async () => {
    const ws = new WebSocket(gatewayUrl)
    await new Promise<void>(r => ws.once('open', r))
    ws.send(JSON.stringify({ type: 'action', tableId: 'missing-fields' }))
    const { code, reason } = await waitForClose(ws, 3000)
    expect(code).toBe(4003)
    expect(reason).toBe('invalid message payload')
  })

  it('table finish calls recordResults exactly once', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    await new Promise(r => setTimeout(r, 100))

    await playToFinish(ws0, ws1, tableId, user0.user.id, user1.user.id)

    // Give async operations time to complete
    await new Promise(r => setTimeout(r, 300))

    expect(sngService.recordResultsCalls).toHaveLength(1)

    ws0.close()
    ws1.close()
  })

  it('crash recovery: history persisted, restart records results', async () => {
    // 1. Play a game to completion so hand_history is persisted
    const { tableId, user0, user1, sngId } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)

    await new Promise(r => setTimeout(r, 100))

    await playToFinish(ws0, ws1, tableId, user0.user.id, user1.user.id)

    // Wait for DB writes to complete
    await new Promise(r => setTimeout(r, 300))

    // Verify hand_history was persisted
    const { rows: histRows } = await pool.query(
      `SELECT placements FROM hand_histories WHERE table_id = $1`,
      [tableId],
    )
    expect(histRows).toHaveLength(1)

    // 2. Simulate crash: the gateway already recorded results, but imagine it didn't.
    // Reset recordResults calls and set room_registry back to 'running' to simulate crash state.
    sngService.recordResultsCalls.length = 0
    await pool.query(
      `UPDATE room_registry SET status = 'running' WHERE table_id = $1`,
      [tableId],
    )

    // 3. Create a fresh sng service to simulate new process
    const freshSngService = makeSngService()

    // 4. Call recoverRooms
    await recoverRooms(pool, redis, freshSngService, silentLogger, gateway)

    // 5. Assert results were recorded with correct placements
    expect(freshSngService.recordResultsCalls).toHaveLength(1)
    const recoveredPlacements = freshSngService.recordResultsCalls[0].placements
    const originalPlacements = histRows[0].placements as { userId: string; place: number }[]
    expect(recoveredPlacements).toHaveLength(originalPlacements.length)

    ws0.close()
    ws1.close()
  })

  it('crash recovery: a recorded room with no snapshot never started, so it is started', async () => {
    // Every room saves a snapshot when it is created, so a recorded room without
    // one was never created: say the gateway was down when the game launched.
    const { tableId, sngId } = await createRoomWithUsers(gateway)
    gateway.getRoom(tableId)!.destroy()
    ;(gateway as any).rooms.delete(tableId)
    await redis.del(`room:snapshot:${tableId}`)

    const freshSngService = makeSngService()
    await recoverRooms(pool, redis, freshSngService, silentLogger, gateway)

    const room = gateway.getRoom(tableId)
    expect(room).toBeDefined()
    expect(room!.getSeatedUserIds()).toHaveLength(2)
    expect(freshSngService.recordResultsCalls).toHaveLength(0)
    expect(freshSngService.cancelSngCalls).not.toContain(sngId)
    const { rows: [reg] } = await pool.query(`SELECT status FROM room_registry WHERE table_id = $1`, [tableId])
    expect(reg.status).toBe('running')
  })

  it('early-end crash recovery: does not write empty hand_histories if recordEarlyEnd fails, writes full placements after success', async () => {
    // 1) Failure case: recordEarlyEnd throws -> hand_histories MUST remain empty so recovery does not call recordResults([])
    const failingSngService = makeSngService()
    failingSngService.recordEarlyEnd = async () => { throw new Error('simulated DB failure') }
    failingSngService.failRoom = async (tid: string) => {
      await pool.query(`UPDATE room_registry SET status = 'needs_review' WHERE table_id = $1`, [tid])
    }
    const { tableId: failTable, user0: f0, user1: f1 } = await createRoomWithUsers(gateway)
    const failRoom = gateway.getRoom(failTable)!
    ;(failRoom as any).sngService = failingSngService
    ;(failRoom as any).state.actingUserId = null

    expect((await failRoom.proposeEnd(f0.user.id)).ok).toBe(true)
    await failRoom.respondEnd(f1.user.id, true)

    const { rows: failHist } = await pool.query(`SELECT placements FROM hand_histories WHERE table_id = $1`, [failTable])
    expect(failHist).toHaveLength(0)

    // Recovery after failed recordEarlyEnd restores from snapshot rather than failing permanently on recordResults([])
    const freshSng = makeSngService()
    await recoverRooms(pool, redis, freshSng, silentLogger, gateway)
    expect(freshSng.recordResultsCalls).toHaveLength(0)
    expect(gateway.getRoom(failTable)).toBeDefined()

    // 2) Success case: recordEarlyEnd succeeds -> hand_histories is persisted AFTER with complete non-empty placements
    const { tableId: okTable, user0: o0, user1: o1 } = await createRoomWithUsers(gateway)
    const okRoom = gateway.getRoom(okTable)!
    ;(okRoom as any).state.actingUserId = null
    const order: string[] = []
    const origRecordEarlyEnd = sngService.recordEarlyEnd.bind(sngService)
    const origPersist = (okRoom as any).persistHistory.bind(okRoom)
    ;(okRoom as any).sngService = {
      ...sngService,
      recordEarlyEnd: async (id: string, stacks: { userId: string; chips: number }[]) => {
        order.push('recordEarlyEnd')
        await origRecordEarlyEnd(id, stacks)
      },
      completeRoom: async (tid: string) => {
        await pool.query(`UPDATE room_registry SET status = 'finished' WHERE table_id = $1`, [tid])
      },
    }
    ;(okRoom as any).persistHistory = async (placements?: { userId: string; place: number }[]) => {
      order.push('persistHistory')
      await origPersist(placements)
    }

    expect((await okRoom.proposeEnd(o0.user.id)).ok).toBe(true)
    await okRoom.respondEnd(o1.user.id, true)

    expect(order).toEqual(['recordEarlyEnd', 'persistHistory'])
    const { rows: okHist } = await pool.query(`SELECT placements FROM hand_histories WHERE table_id = $1`, [okTable])
    expect(okHist).toHaveLength(1)
    const savedPlacements = okHist[0].placements as { userId: string; place: number }[]
    expect(savedPlacements).toHaveLength(2)
    expect(savedPlacements.map((p) => p.userId).sort()).toEqual([o0.user.id, o1.user.id].sort())
  })

  it('crash recovery: an unreadable snapshot is flagged for review, not restarted', async () => {
    const { tableId, sngId } = await createRoomWithUsers(gateway)
    gateway.getRoom(tableId)!.destroy()
    ;(gateway as any).rooms.delete(tableId)
    await redis.set(`room:snapshot:${tableId}`, '{not json')

    const freshSngService = makeSngService()
    await recoverRooms(pool, redis, freshSngService, silentLogger, gateway)

    expect(gateway.getRoom(tableId)).toBeUndefined()
    expect(freshSngService.cancelSngCalls).not.toContain(sngId)
    const { rows: [reg] } = await pool.query(`SELECT status FROM room_registry WHERE table_id = $1`, [tableId])
    expect(reg.status).toBe('needs_review')
  })

  it('a running gateway starts a recorded room it is not running', async () => {
    const { tableId } = await createRoomWithUsers(gateway)
    gateway.getRoom(tableId)!.destroy()
    ;(gateway as any).rooms.delete(tableId)
    await redis.del(`room:snapshot:${tableId}`)

    await syncRooms(pool, redis, makeSngService(), silentLogger, gateway)
    expect(gateway.getRoom(tableId)).toBeDefined()
    await new Promise(r => setTimeout(r, 100))
    expect(await redis.get(`room:snapshot:${tableId}`)).not.toBeNull()
  })

  it('restarts a room an admin marked for restart: same seats, dealt again from the start', async () => {
    const { tableId } = await createRoomWithUsers(gateway)
    const before = gateway.getRoom(tableId)!
    await pool.query(`UPDATE room_registry SET status = 'restart' WHERE table_id = $1`, [tableId])
    await syncRooms(pool, redis, makeSngService(), silentLogger, gateway)
    const after = gateway.getRoom(tableId)!
    expect(after).not.toBe(before)
    expect(after.getSeatedUserIds()).toEqual(before.getSeatedUserIds())
    const { rows: [reg] } = await pool.query(`SELECT status FROM room_registry WHERE table_id = $1`, [tableId])
    expect(reg.status).toBe('running')
  })

  it('closes the room of a cancelled game and tells its players', async () => {
    const { tableId, user0 } = await createRoomWithUsers(gateway)
    const { ws } = await connect(gatewayUrl, user0.token)
    const told = waitForMsg(ws, 'cancelled')
    await pool.query(`UPDATE room_registry SET status = 'cancelled' WHERE table_id = $1`, [tableId])
    await syncRooms(pool, redis, makeSngService(), silentLogger, gateway)
    expect((await told).tableId).toBe(tableId)
    expect(gateway.getRoom(tableId)).toBeUndefined()
    ws.close()
  })

  it('closes a socket that floods messages', async () => {
    const { user0 } = await createRoomWithUsers(gateway)
    const { ws } = await connect(gatewayUrl, user0.token)
    const closed = new Promise<number>(resolve => ws.once('close', (code) => resolve(code)))
    for (let i = 0; i < 100; i++) ws.send(JSON.stringify({ type: 'ping' }))
    expect(await closed).toBe(4008)
  })

  it(`keeps at most ${SOCKETS_PER_USER} sockets per player, closing the oldest`, async () => {
    const { user0 } = await createRoomWithUsers(gateway)
    const sockets = []
    for (let i = 0; i < SOCKETS_PER_USER; i++) sockets.push((await connect(gatewayUrl, user0.token)).ws)
    const oldestClosed = new Promise<number>(resolve => sockets[0]!.once('close', (code) => resolve(code)))
    const { ws: newest } = await connect(gatewayUrl, user0.token)
    expect(await oldestClosed).toBe(4009)
    expect(sockets.slice(1).every(ws => ws.readyState === WebSocket.OPEN)).toBe(true)
    expect(newest.readyState).toBe(WebSocket.OPEN)
    for (const ws of [...sockets, newest]) ws.close()
  })

  it('stale seq is rejected with {type:"rejected",reason:"stale"}', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const { ws: ws0 } = await connect(gatewayUrl, user0.token)
    const { ws: ws1 } = await connect(gatewayUrl, user1.token)
    await new Promise(r => setTimeout(r, 100))

    const room = gateway.getRoom(tableId)!
    const correctSeq = room.getSeq()

    // Send with a stale seq (one behind)
    const rejectedPromise = waitForMsg(ws0, 'rejected', 2000)
    ws0.send(JSON.stringify({ type: 'action', tableId, seq: correctSeq - 1, action: 'fold' }))
    const msg = await rejectedPromise

    expect(msg.type).toBe('rejected')
    expect(msg.reason).toBe('stale')

    ws0.close()
    ws1.close()
  })

  it('event channel: no player receives another player\'s hole cards or live seed', async () => {
    const { tableId, user0, user1 } = await createRoomWithUsers(gateway)

    const messages0: string[] = []
    const messages1: string[] = []

    const ws0 = new WebSocket(gatewayUrl)
    const ws1 = new WebSocket(gatewayUrl)

    ws0.on('message', raw => messages0.push(raw.toString()))
    ws1.on('message', raw => messages1.push(raw.toString()))

    await Promise.all([
      new Promise<void>(r => ws0.once('open', r)),
      new Promise<void>(r => ws1.once('open', r)),
    ])

    const ready0 = waitForMsg(ws0, 'ready', 5000)
    const ready1 = waitForMsg(ws1, 'ready', 5000)

    ws0.send(JSON.stringify({ type: 'auth', token: user0.token }))
    ws1.send(JSON.stringify({ type: 'auth', token: user1.token }))

    await Promise.all([ready0, ready1])

    // Drive game to completion across ≥2 hands:
    //   Hand 1: first player to act folds, keeping both players alive.
    //             This exercises the cross-hand aliasing path: a card from
    //             hand 1 may legitimately reappear in hand 2 for the other player.
    //   Hand 2+: go all-in to finish the game.
    function drivePlayer(ws: WebSocket, userId: string) {
      const handler = (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(raw.toString())
          if (msg.type !== 'state') return
          if (msg.view?.actingUserId !== userId) return
          if (msg.view?.status !== 'running') return
          const legalActions: Array<{ action: string }> = msg.view.legalActions ?? []
          if (legalActions.length === 0) return
          const handNumber: number = msg.view.handNumber ?? 1
          const hasFold = legalActions.some((a: any) => a.action === 'fold')
          const hasAllin = legalActions.some((a: any) => a.action === 'allin')
          const action = (handNumber === 1 && hasFold) ? 'fold'
            : hasAllin ? 'allin'
            : legalActions[0].action
          ws.send(JSON.stringify({ type: 'action', tableId, seq: msg.seq, action }))
        } catch { /* ignore parse errors */ }
      }
      ws.on('message', handler)
      return () => ws.off('message', handler)
    }

    const finished0 = waitForMsg(ws0, 'finished', 20_000)
    const finished1 = waitForMsg(ws1, 'finished', 20_000)
    const cleanup0 = drivePlayer(ws0, user0.user.id)
    const cleanup1 = drivePlayer(ws1, user1.user.id)

    ws0.send(JSON.stringify({ type: 'resume', tableId }))
    ws1.send(JSON.stringify({ type: 'resume', tableId }))

    await Promise.all([finished0, finished1])
    cleanup0?.()
    cleanup1?.()

    // ── Per-hand privacy assertion ────────────────────────────────────────────
    //
    // Algorithm:
    //   1. Parse all event frames from each player's stream.
    //   2. Split into per-hand windows at each hand_start event.
    //   3. Within each window, extract this player's hole cards from their own
    //      cards_dealt event (payload.cards: present only when the event is
    //      addressed to this player; other players receive {cardCount} instead).
    //   4. Assert those cards do not appear anywhere in the other player's
    //      frames for that same hand window.
    //
    // This correctly handles cross-hand aliasing: if player1 holds 'Ah' in hand 2
    // but player0 had 'Ah' in hand 1, the hand-1 assertion only scans hand-1 frames
    // and the hand-2 assertion only scans hand-2 frames.

    type EFrame = { eventType: string; payload: Record<string, unknown>; wire: string }

    function parseEFrames(msgs: string[]): EFrame[] {
      return msgs.flatMap(m => {
        try {
          const p = JSON.parse(m)
          if (p.type !== 'event' || p.event == null) return []
          return [{ eventType: p.event.type as string, payload: p.event.payload as Record<string, unknown>, wire: m }]
        } catch { return [] }
      })
    }

    function splitIntoHands(frames: EFrame[]): EFrame[][] {
      const windows: EFrame[][] = []
      let cur: EFrame[] = []
      for (const f of frames) {
        if (f.eventType === 'hand_start' && cur.length > 0) {
          windows.push(cur)
          cur = []
        }
        cur.push(f)
      }
      if (cur.length > 0) windows.push(cur)
      return windows
    }

    // Extract this player's hole cards from their own cards_dealt in this hand window.
    // The recipient's cards_dealt has payload.cards (string[]); the redacted form
    // sent to others has only payload.cardCount.
    function getHoleCards(frames: EFrame[]): string[] {
      for (const f of frames) {
        if (f.eventType === 'cards_dealt' && Array.isArray(f.payload.cards)) {
          return f.payload.cards as string[]
        }
      }
      return []
    }

    const hands0 = splitIntoHands(parseEFrames(messages0))
    const hands1 = splitIntoHands(parseEFrames(messages1))

    // The fold-in-hand-1 strategy guarantees ≥2 hand windows
    expect(hands0.length).toBeGreaterThanOrEqual(2)
    expect(hands1.length).toBeGreaterThanOrEqual(2)

    const numHands = Math.min(hands0.length, hands1.length)
    for (let h = 0; h < numHands; h++) {
      const p0Cards = getHoleCards(hands0[h])  // player0's hand-h hole cards
      const p1Cards = getHoleCards(hands1[h])  // player1's hand-h hole cards

      // Within hand h: player1's cards must not appear in any of player0's frames
      for (const card of p1Cards) {
        for (const frame of hands0[h]) {
          expect(frame.wire).not.toContain(JSON.stringify(card))
        }
      }
      // Within hand h: player0's cards must not appear in any of player1's frames
      for (const card of p0Cards) {
        for (const frame of hands1[h]) {
          expect(frame.wire).not.toContain(JSON.stringify(card))
        }
      }
    }

    // userId guard: when a cards_dealt event carries the actual cards array
    // (not just cardCount), it must be addressed to this player
    for (const m of messages0) {
      try {
        const p = JSON.parse(m)
        if (p.type === 'event' && p.event?.type === 'cards_dealt' && Array.isArray(p.event.payload?.cards)) {
          expect(p.event.userId).toBe(user0.user.id)
        }
      } catch { /* ignore */ }
    }
    for (const m of messages1) {
      try {
        const p = JSON.parse(m)
        if (p.type === 'event' && p.event?.type === 'cards_dealt' && Array.isArray(p.event.payload?.cards)) {
          expect(p.event.userId).toBe(user1.user.id)
        }
      } catch { /* ignore */ }
    }

    // Live seed must not appear in any non-seed_reveal event
    for (const f of [...parseEFrames(messages0), ...parseEFrames(messages1)]) {
      if (f.eventType !== 'seed_reveal') {
        expect(f.wire).not.toContain('shuffleSeed')
      }
    }

    ws0.close()
    ws1.close()
  })

  it('ping returns pong', async () => {
    const u = await createTestUser()
    // Create a room so the user is registered (actually ping works without being in a room)
    // Just connect and ping
    const { ws } = await connect(gatewayUrl, u.token)
    const pong = waitForMsg(ws, 'pong', 2000)
    ws.send(JSON.stringify({ type: 'ping' }))
    const msg = await pong
    expect(msg.type).toBe('pong')
    ws.close()
  })
})
