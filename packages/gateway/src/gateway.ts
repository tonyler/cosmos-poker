import { WebSocketServer } from 'ws'
import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { resolveSession } from '@poker/auth'
import { getUserById } from '@poker/ledger'
import { ClientMessage } from './types.js'
import type { SngService, ChessMatchService, Logger } from './types.js'
import { GATEWAY_GAME_ID_RE, type GatewayGameModule } from './game-module.js'
import { Room } from './room.js'
import { ChessRoom } from './chess-room.js'
import type { TableConfig } from '@poker/table'
import type { ChessState } from '@poker/chess'

const CORE_MESSAGE_TYPES = new Set([
  'auth', 'action', 'resume', 'ping', 'back', 'vote_end_propose', 'vote_end_respond',
  'chess_move', 'chess_resign', 'chess_draw_offer', 'chess_draw_accept', 'chess_draw_decline',
])

const AUTH_TIMEOUT_MS = 5_000
const SOCKET_LIVENESS_INTERVAL_MS = 20_000
/** Messages a socket may send: a burst, refilled per second. Play needs ~1/s. */
const MESSAGE_BURST = 30
const MESSAGES_PER_SECOND = 10
/** Open sockets per player (tabs, reconnects); a new one closes the oldest. */
export const SOCKETS_PER_USER = 4

export interface GatewayDeps {
  pool: Pool
  redis: Redis
  sngService: SngService
  chessMatchService?: ChessMatchService
  gameModules?: GatewayGameModule[]
  log: Logger
  port?: number
}

export class Gateway {
  public readonly wss: WebSocketServer
  private readonly rooms      = new Map<string, Room>()
  private readonly chessRooms = new Map<string, ChessRoom>()
  private readonly gameModules = new Map<string, GatewayGameModule>()
  private readonly moduleMessageRoutes = new Map<string, GatewayGameModule>()
  // Authenticated sockets are retained so a room created moments after a
  // game starts can immediately subscribe waiting players.
  private readonly socketUsers    = new Map<WebSocket, string>()
  private readonly socketLiveness = new Map<WebSocket, boolean>()
  private readonly livenessTimer: NodeJS.Timeout
  // ponytail: per-user rate limit shared across all sockets
  private readonly userRateLimit  = new Map<string, { tokens: number; refilledAt: number }>()

  constructor(private readonly deps: GatewayDeps) {
    this.wss = new WebSocketServer({ port: deps.port ?? 0, maxPayload: 64 * 1024 })
    for (const mod of deps.gameModules ?? []) this.registerGameModule(mod)
    this.wss.on('connection', ws => this.handleConnection(ws))
    // Browser clients automatically answer native WebSocket pings. This gives
    // the server authoritative presence when a mobile network dies silently.
    this.livenessTimer = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (!this.socketLiveness.get(ws)) {
          ws.terminate()
          continue
        }
        this.socketLiveness.set(ws, false)
        ws.ping()
      }
    }, SOCKET_LIVENESS_INTERVAL_MS)
  }

  /** Create a new Room for a table that just started. */
  createRoom(tableId: string, sngId: string, config: TableConfig): Room {
    const existing = this.rooms.get(tableId)
    if (existing) return existing

    const room = new Room(
      tableId, sngId, config,
      this.deps.pool, this.deps.redis, this.deps.sngService, this.deps.log,
      (id) => this.rooms.delete(id),
    )
    this.rooms.set(tableId, room)
    this.subscribeConnectedPlayers(room)
    return room
  }

  /** Restore a Room from a Redis snapshot (crash recovery). */
  restoreRoom(tableId: string, sngId: string, config: TableConfig, snapshot: string): Room {
    const existing = this.rooms.get(tableId)
    if (existing) return existing

    const room = new Room(
      tableId, sngId, config,
      this.deps.pool, this.deps.redis, this.deps.sngService, this.deps.log,
      (id) => this.rooms.delete(id),
      snapshot,
    )
    this.rooms.set(tableId, room)
    this.subscribeConnectedPlayers(room)
    return room
  }

  getRoom(tableId: string): Room | undefined {
    return this.rooms.get(tableId)
  }

  roomIds(): string[] {
    return [...this.rooms.keys()]
  }

  // ── Chess room management ──────────────────────────────────────────────────

  restoreChessRoom(state: ChessState): ChessRoom {
    const matchId = state.config.matchId
    const existing = this.chessRooms.get(matchId)
    if (existing) return existing
    this.requireChessService()
    const room = new ChessRoom(
      matchId, state, this.deps.pool, this.deps.chessMatchService!, this.deps.log,
      id => this.chessRooms.delete(id),
    )
    this.chessRooms.set(matchId, room)
    this.subscribeConnectedChessPlayers(room)
    return room
  }

  getChessRoom(matchId: string): ChessRoom | undefined {
    return this.chessRooms.get(matchId)
  }

  chessRoomIds(): string[] {
    return [...this.chessRooms.keys()]
  }

  private requireChessService(): void {
    if (!this.deps.chessMatchService) {
      throw new Error('Gateway: chessMatchService not configured')
    }
  }

  private subscribeConnectedChessPlayers(room: ChessRoom): void {
    for (const [ws, userId] of this.socketUsers) {
      if (ws.readyState === ws.OPEN && room.isPlayer(userId)) room.join(userId, ws)
    }
  }

  // ── Pluggable board-game modules ───────────────────────────────────────────

  registerGameModule(mod: GatewayGameModule): void {
    if (!GATEWAY_GAME_ID_RE.test(mod.id)) {
      throw new Error(`Invalid gateway game module id: ${mod.id}`)
    }
    if (this.gameModules.has(mod.id)) {
      throw new Error(`Gateway game module already registered: ${mod.id}`)
    }
    for (const msgType of mod.messageTypes) {
      if (CORE_MESSAGE_TYPES.has(msgType) || this.moduleMessageRoutes.has(msgType)) {
        throw new Error(`Gateway message type already claimed: ${msgType}`)
      }
    }
    this.gameModules.set(mod.id, mod)
    for (const msgType of mod.messageTypes) {
      this.moduleMessageRoutes.set(msgType, mod)
    }
    for (const room of mod.getRooms()) {
      for (const [ws, userId] of this.socketUsers) {
        if (ws.readyState === ws.OPEN && room.isParticipant(userId)) room.join(userId, ws)
      }
    }
  }

  getGameModule(id: string): GatewayGameModule | undefined {
    return this.gameModules.get(id)
  }

  listGameModules(): GatewayGameModule[] {
    return [...this.gameModules.values()]
  }

  async syncGameModules(startup = false): Promise<void> {
    const results = await Promise.allSettled(
      [...this.gameModules.values()].map(mod =>
        mod.syncRooms?.({ pool: this.deps.pool, redis: this.deps.redis, log: this.deps.log, startup }),
      ),
    )
    for (const result of results) {
      if (result.status === 'rejected') {
        this.deps.log.error({ err: result.reason }, 'Syncing pluggable game module failed')
      }
    }
  }

  /** Stop a room. Players are told the game was cancelled, unless it is
   * closing `quietly` to be dealt again (they then get the new table). */
  closeRoom(tableId: string, opts: { quietly?: boolean } = {}): void {
    const room = this.rooms.get(tableId)
    if (!room) return
    if (!opts.quietly) room.broadcast(JSON.stringify({ type: 'cancelled', tableId }))
    room.destroy()
    this.rooms.delete(tableId)
  }

  private subscribeConnectedPlayers(room: Room): void {
    for (const [ws, userId] of this.socketUsers) {
      if (ws.readyState === ws.OPEN && room.isSeated(userId)) room.join(userId, ws)
    }
  }

  async close(): Promise<void> {
    clearInterval(this.livenessTimer)
    await Promise.all([
      ...[...this.rooms.values()].map(room => room.stop()),
      ...[...this.chessRooms.values()].map(room => room.stop()),
      ...[...this.gameModules.values()].map(mod =>
        mod.closeAll ? mod.closeAll() : Promise.all([...mod.getRooms()].map(room => room.stop())),
      ),
    ])
    this.rooms.clear()
    this.chessRooms.clear()
    // Terminate all open client connections so wss.close() doesn't hang
    for (const client of this.wss.clients) client.terminate()
    await new Promise<void>((res, rej) => this.wss.close(e => e ? rej(e) : res()))
  }

  // ── Connection lifecycle ───────────────────────────────────────────────────

  private handleConnection(ws: WebSocket): void {
    let userId: string | null = null
    let sessionToken: string | null = null
    let authed = false
    let closed = false
    this.socketLiveness.set(ws, true)
    ws.on('pong', () => this.socketLiveness.set(ws, true))

    const authTimeout = setTimeout(() => {
      if (!authed) {
        this.deps.log.warn({}, 'Auth timeout — closing socket')
        ws.close(4001, 'auth timeout')
      }
    }, AUTH_TIMEOUT_MS)

    // Per-socket rate limit for pre-auth messages; after auth, switches to per-user
    let socketTokens = MESSAGE_BURST
    let socketRefilledAt = Date.now()
    ws.on('message', async (raw) => {
      const now = Date.now()
      // Use per-user rate limit when authenticated, per-socket otherwise
      if (userId) {
        let rl = this.userRateLimit.get(userId)
        if (!rl) { rl = { tokens: MESSAGE_BURST, refilledAt: now }; this.userRateLimit.set(userId, rl) }
        rl.tokens = Math.min(MESSAGE_BURST, rl.tokens + ((now - rl.refilledAt) / 1000) * MESSAGES_PER_SECOND)
        rl.refilledAt = now
        if (rl.tokens < 1) { ws.close(4008, 'too many messages'); return }
        rl.tokens -= 1
      } else {
        socketTokens = Math.min(MESSAGE_BURST, socketTokens + ((now - socketRefilledAt) / 1000) * MESSAGES_PER_SECOND)
        socketRefilledAt = now
        if (socketTokens < 1) { ws.close(4008, 'too many messages'); return }
        socketTokens -= 1
      }

      let rawObj: unknown
      let parsed: ReturnType<typeof ClientMessage.safeParse> | undefined

      try {
        rawObj = JSON.parse(raw.toString())
      } catch {
        ws.close(4002, 'invalid JSON')
        return
      }

      const rawType = typeof rawObj === 'object' && rawObj !== null ? (rawObj as { type?: unknown }).type : undefined
      const pluginModule = typeof rawType === 'string' ? this.moduleMessageRoutes.get(rawType) : undefined
      if (pluginModule) {
        if (!authed || !userId) {
          ws.close(4001, 'not authenticated')
          return
        }
        try {
          const currentSession = sessionToken ? await resolveSession(sessionToken) : null
          if (!currentSession || currentSession.userId !== userId) {
            ws.close(4004, 'session expired or revoked')
            return
          }
        } catch (err) {
          this.deps.log.error({ err }, 'Session revalidation error')
          ws.close(4006, 'auth error')
          return
        }
        await pluginModule.handleMessage(userId, ws, rawObj as Record<string, unknown>)
        return
      }

      parsed = ClientMessage.safeParse(rawObj)

      if (!parsed.success) {
        const reason = typeof rawType === 'string' && CORE_MESSAGE_TYPES.has(rawType)
          ? 'invalid message payload'
          : 'unknown message type'
        ws.close(4003, reason)
        return
      }

      const msg = parsed.data

      // ── Auth ──────────────────────────────────────────────────────────────
      if (msg.type === 'auth') {
        if (authed) return  // ignore duplicate auth
        try {
          const session = await resolveSession(msg.token)
          if (!session) { ws.close(4004, 'invalid token'); return }
          if (closed) return

          const user = await getUserById(session.userId)
          if (!user) { ws.close(4005, 'user not found'); return }
          if (closed) return

          userId = user.id
          sessionToken = msg.token
          authed = true
          // Map order is insertion order: the first of this user's sockets is the oldest.
          const mine = [...this.socketUsers].filter(([, id]) => id === userId).map(([socket]) => socket)
          for (const old of mine.slice(0, Math.max(0, mine.length - SOCKETS_PER_USER + 1))) {
            old.close(4009, 'opened elsewhere')
          }
          this.socketUsers.set(ws, userId)
          clearTimeout(authTimeout)

          // Find poker tables for the poker client resume protocol.
          const seatedAt = [
            ...[...this.rooms.values()].filter(r => r.isSeated(userId!)).map(r => r.tableId),
          ]

          // Fetch display names for everyone at the user's tables
          const allUserIds = [...new Set(
            seatedAt.flatMap(tid => this.rooms.get(tid)?.getSeatedUserIds() ?? []),
          )]
          const names: Record<string, { firstName: string | null; username: string | null; displayName: string | null; photoUrl: string | null; customPhoto: string | null }> = {}
          if (allUserIds.length > 0) {
            const { rows } = await this.deps.pool.query<{ id: string; first_name: string | null; username: string | null; display_name: string | null; photo_url: string | null; custom_photo: string | null }>(
              'SELECT id, first_name, username, display_name, photo_url, custom_photo FROM users WHERE id = ANY($1)',
              [allUserIds],
            )
            for (const row of rows) names[row.id] = { firstName: row.first_name, username: row.username, displayName: row.display_name ?? null, photoUrl: row.photo_url ?? null, customPhoto: row.custom_photo ?? null }
          }
          // An auth lookup can outlive a network disconnect. Do not add a
          // closed socket to a room, or it becomes a ghost connection.
          if (closed) return

          ws.send(JSON.stringify({ type: 'ready', tables: seatedAt, names }))

          // Authentication is the single subscription step. It provides a
          // current snapshot without a second resume round-trip.
          for (const room of this.rooms.values()) {
            if (room.isSeated(userId)) room.join(userId, ws)
          }
          for (const room of this.chessRooms.values()) {
            if (room.isPlayer(userId)) room.join(userId, ws)
          }
          for (const mod of this.gameModules.values()) {
            for (const room of mod.getRooms()) {
              if (room.isParticipant(userId)) room.join(userId, ws)
            }
          }
        } catch (err) {
          this.deps.log.error({ err }, 'Auth error')
          ws.close(4006, 'auth error')
        }
        return
      }

      // All subsequent messages require auth
      if (!authed || !userId) {
        ws.close(4001, 'not authenticated')
        return
      }

      // Sessions can be revoked while a socket remains open. Re-check before
      // every authenticated operation so logout and expiry cannot leave a
      // permanently authorized table connection.
      try {
        const currentSession = sessionToken ? await resolveSession(sessionToken) : null
        if (!currentSession || currentSession.userId !== userId) {
          ws.close(4004, 'session expired or revoked')
          return
        }
      } catch (err) {
        this.deps.log.error({ err }, 'Session revalidation error')
        ws.close(4006, 'auth error')
        return
      }

      // ── Ping ─────────────────────────────────────────────────────────────
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }))
        return
      }

      // ── Action ───────────────────────────────────────────────────────────
      if (msg.type === 'action') {
        const room = this.rooms.get(msg.tableId)
        if (!room) return

        if (!room.isSeated(userId)) {
          // Potential attack — log and ignore
          this.deps.log.warn({ userId, tableId: msg.tableId }, 'Action for table user is not seated at')
          return
        }

        if (msg.seq !== room.getSeq()) {
          ws.send(JSON.stringify({ type: 'rejected', reason: 'stale' }))
          return
        }

        // CRITICAL: use socket's userId, never msg body's userId
        await room.handleAction(userId, msg.action, msg.amount)
        return
      }

      if (msg.type === 'back') {
        const room = this.rooms.get(msg.tableId)
        if (room?.isSeated(userId)) room.markBack(userId)
        return
      }

      // ── Vote to end ─────────────────────────────────────────────────────
      if (msg.type === 'vote_end_propose') {
        const room = this.rooms.get(msg.tableId)
        if (!room || !room.isSeated(userId)) return
        const result = await room.proposeEnd(userId)
        if (!result.ok) {
          ws.send(JSON.stringify({ type: 'rejected', reason: result.reason }))
        }
        return
      }

      if (msg.type === 'vote_end_respond') {
        const room = this.rooms.get(msg.tableId)
        if (!room || !room.isSeated(userId)) return
        await room.respondEnd(userId, msg.accept)
        return
      }

      // ── Resume ───────────────────────────────────────────────────────────
      if (msg.type === 'resume') {
        const room = this.rooms.get(msg.tableId)
        if (!room) {
          ws.send(JSON.stringify({ type: 'room_unavailable', tableId: msg.tableId, reason: 'not_found' }))
          return
        }

        if (!room.isSeated(userId)) {
          ws.send(JSON.stringify({ type: 'room_unavailable', tableId: msg.tableId, reason: 'not_seated' }))
          return
        }

        // Legacy clients may still send resume. They are already subscribed by
        // auth, so return one snapshot without rejoining or fanning it out to
        // the user's other tabs.
        room.sendViewToSocket(userId, ws)
        return
      }

      // ── Chess ─────────────────────────────────────────────────────────────

      if (msg.type === 'chess_move') {
        const room = this.chessRooms.get(msg.matchId)
        if (!room) return
        if (!room.isPlayer(userId)) {
          this.deps.log.warn({ userId, matchId: msg.matchId }, 'Chess move from non-player')
          return
        }
        room.handleMove(userId, msg.from, msg.to, msg.promotion)
        return
      }

      if (msg.type === 'chess_resign') {
        const room = this.chessRooms.get(msg.matchId)
        if (!room) return
        if (!room.isPlayer(userId)) return
        room.handleResign(userId)
        return
      }

      if (msg.type === 'chess_draw_offer') {
        const room = this.chessRooms.get(msg.matchId)
        if (!room) return
        if (!room.isPlayer(userId)) return
        room.handleDrawOffer(userId)
        return
      }

      if (msg.type === 'chess_draw_accept') {
        const room = this.chessRooms.get(msg.matchId)
        if (!room) return
        if (!room.isPlayer(userId)) return
        room.handleDrawAccept(userId)
        return
      }

      if (msg.type === 'chess_draw_decline') {
        const room = this.chessRooms.get(msg.matchId)
        if (!room) return
        if (!room.isPlayer(userId)) return
        room.handleDrawDecline(userId)
        return
      }
    })

    ws.on('close', () => {
      closed = true
      this.socketLiveness.delete(ws)
      this.socketUsers.delete(ws)
      clearTimeout(authTimeout)
      if (userId) {
        for (const room of this.rooms.values())      room.leave(userId!, ws)
        for (const room of this.chessRooms.values()) room.leave(userId!, ws)
        for (const mod of this.gameModules.values()) {
          for (const room of mod.getRooms()) room.leave(userId!, ws)
        }
      }
    })

    ws.on('error', (err) => {
      this.deps.log.error({ err }, 'WebSocket error')
    })
  }
}
