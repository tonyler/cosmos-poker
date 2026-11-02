import { WebSocketServer } from 'ws'
import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { resolveSession } from '@poker/auth'
import { getUserByTelegramId } from '@poker/ledger'
import { ClientMessage } from './types.js'
import type { SngService, Logger, TournamentHooks } from './types.js'
import { Room } from './room.js'
import type { TableConfig } from '@poker/table'
import type { TournamentCoordinator, TableStartConfig, TableSummary } from '@poker/tournament'

const AUTH_TIMEOUT_MS = 5_000
const SOCKET_LIVENESS_INTERVAL_MS = 20_000

export interface GatewayDeps {
  pool: Pool
  redis: Redis
  sngService: SngService
  log: Logger
  port?: number
}

export class Gateway {
  public readonly wss: WebSocketServer
  private readonly rooms = new Map<string, Room>()
  // Authenticated sockets are retained so a room created moments after a
  // tournament becomes running can immediately subscribe waiting players.
  private readonly socketUsers = new Map<WebSocket, string>()
  private readonly socketLiveness = new Map<WebSocket, boolean>()
  private readonly livenessTimer: NodeJS.Timeout
  // Maps sngId → set of tableIds for multi-table tournaments
  private readonly tournamentRooms = new Map<string, Set<string>>()

  constructor(private readonly deps: GatewayDeps) {
    this.wss = new WebSocketServer({ port: deps.port ?? 0, maxPayload: 64 * 1024 })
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

  /** Create all rooms for a multi-table tournament in one call.
   *  Each room is wired to the coordinator via TournamentHooks. */
  createTournamentRooms(
    sngId: string,
    tables: { tableId: string; config: TableConfig }[],
    coordinator: TournamentCoordinator,
    maxPerTable: number,
  ): Room[] {
    const tableIdSet = new Set(tables.map(t => t.tableId))
    this.tournamentRooms.set(sngId, tableIdSet)

    return tables.map(({ tableId, config }) => {
      if (this.rooms.has(tableId)) return this.rooms.get(tableId)!
      const hooks = this.makeTournamentHooks(sngId, tableId, coordinator, maxPerTable, config.blindStructure)
      const room = new Room(
        tableId, sngId, config,
        this.deps.pool, this.deps.redis, this.deps.sngService, this.deps.log,
        (id) => { this.rooms.delete(id); tableIdSet.delete(id) },
        undefined,
        hooks,
      )
      this.rooms.set(tableId, room)
      this.subscribeConnectedPlayers(room)
      return room
    })
  }

  private makeTournamentHooks(
    sngId: string,
    tableId: string,
    coordinator: TournamentCoordinator,
    maxPerTable: number,
    blindStructure: import('@poker/table').BlindLevel[],
  ): TournamentHooks {
    return {
      onElimination: async (userId) => {
        await coordinator.recordElimination(sngId, userId, tableId)
      },

      onTableFinished: async (finishedTableId, winner) => {
        // Collect active players from all remaining tables
        const tableIds = this.tournamentRooms.get(sngId) ?? new Set<string>()
        const tables: TableSummary[] = []
        for (const tid of tableIds) {
          const room = this.rooms.get(tid)
          if (!room) continue
          const players = tid === finishedTableId
            ? [winner]  // finished table's only survivor
            : room.getActivePlayers()
          tables.push({ tableId: tid, players })
        }

        // Tournament complete when exactly 1 player remains across all tables
        const totalActive = tables.reduce((n, t) => n + t.players.length, 0)
        if (totalActive === 1) {
          await this.finishTournament(sngId, winner.userId, coordinator)
          this.tournamentRooms.delete(sngId)
          return
        }

        // Ask coordinator to queue rebalance/merge transfers
        const pending = await coordinator.queueRebalance(sngId, tables, maxPerTable)

        // Execute each transfer: schedule removal on source room
        for (const transfer of pending) {
          const fromRoom = this.rooms.get(transfer.fromTableId)
          if (fromRoom) fromRoom.scheduleRemoval(transfer.userId, transfer.id)
        }
      },

      onTransferRemoved: async (transferId, userId, chips) => {
        await coordinator.ackTransferRemoved(transferId)

        // Find the destination and schedule addition
        const { rows } = await this.deps.pool.query<{ to_table_id: string }>(
          `SELECT to_table_id FROM tournament_transfers WHERE id = $1`,
          [transferId],
        )
        const toTableId = rows[0]?.to_table_id
        if (!toTableId) return

        const toRoom = this.rooms.get(toTableId)
        if (!toRoom) return

        const seatIndex = toRoom.getNextAvailableSeat()
        toRoom.scheduleAddition(userId, seatIndex, chips, transferId)
      },

      onTransferAdded: async (transferId, userId) => {
        await coordinator.ackTransferAdded(transferId)

        // Subscribe any already-connected socket for this user to their new room
        // (handles the common case of a mobile client staying connected through the transfer)
        const toTableId = await this.deps.pool.query<{ to_table_id: string }>(
          `SELECT to_table_id FROM tournament_transfers WHERE id = $1`,
          [transferId],
        ).then(r => r.rows[0]?.to_table_id)
        if (!toTableId) return

        const toRoom = this.rooms.get(toTableId)
        if (!toRoom) return

        for (const [ws, wsUserId] of this.socketUsers) {
          if (wsUserId === userId && ws.readyState === ws.OPEN) {
            toRoom.join(userId, ws)
            ws.send(JSON.stringify({ type: 'table_transfer', toTableId }))
          }
        }
      },

      getBlindLevel: async () => {
        const { rows: [row] } = await this.deps.pool.query<{
          blind_level_started_at: Date
        }>(
          `SELECT blind_level_started_at FROM sngs WHERE id = $1`,
          [sngId],
        )
        const startedAt = row?.blind_level_started_at ?? new Date()
        const level = coordinator.getCurrentBlindLevel(startedAt, blindStructure)

        // Compute exact ms when this level started (sum of prior durations)
        let levelStartedAt = startedAt.getTime()
        for (let i = 0; i < level; i++) {
          levelStartedAt += blindStructure[i]!.durationMs
        }

        return { level, levelStartedAt }
      },
    }
  }

  /** Compute final placements, pay out, and notify all connected players. */
  private async finishTournament(
    sngId: string,
    winnerId: string,
    coordinator: TournamentCoordinator,
  ): Promise<void> {
    try {
      const placements = await coordinator.computeFinalPlacements(sngId, winnerId, new Map())
      await this.deps.sngService.recordResults(sngId, placements)

      // Notify every connected socket whose userId is in this tournament
      const participantIds = new Set(placements.map(p => p.userId))
      const msg = JSON.stringify({ type: 'tournament_finished', sngId, placements })
      for (const [ws, wsUserId] of this.socketUsers) {
        if (participantIds.has(wsUserId) && ws.readyState === ws.OPEN) ws.send(msg)
      }

      // Redis event for bot announcements
      await this.deps.redis.publish('poker:tournament:finished', JSON.stringify({ sngId, placements }))
        .catch(() => {})
    } catch (err) {
      this.deps.log.error({ err, sngId }, 'Failed to finish tournament')
      await this.deps.sngService.cancelSng(sngId, 'tournament completion failed — requires review')
        .catch(e => this.deps.log.error({ err: e, sngId }, 'Failed to cancel tournament on error'))
    }
  }

  private subscribeConnectedPlayers(room: Room): void {
    for (const [ws, userId] of this.socketUsers) {
      if (ws.readyState === ws.OPEN && room.isSeated(userId)) room.join(userId, ws)
    }
  }

  async close(): Promise<void> {
    clearInterval(this.livenessTimer)
    for (const room of this.rooms.values()) room.destroy()
    this.rooms.clear()
    // Terminate all open client connections so wss.close() doesn't hang
    for (const client of this.wss.clients) client.terminate()
    await new Promise<void>((res, rej) => this.wss.close(e => e ? rej(e) : res()))
  }

  // ── Connection lifecycle ───────────────────────────────────────────────────

  private handleConnection(ws: WebSocket): void {
    let userId: string | null = null
    let sessionToken: string | null = null
    let telegramUserId: number | null = null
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

    ws.on('message', async (raw) => {
      let parsed: ReturnType<typeof ClientMessage.safeParse>

      try {
        parsed = ClientMessage.safeParse(JSON.parse(raw.toString()))
      } catch {
        ws.close(4002, 'invalid JSON')
        return
      }

      if (!parsed.success) {
        ws.close(4003, 'unknown message type')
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

          const user = await getUserByTelegramId(BigInt(session.telegramUserId))
          if (!user) { ws.close(4005, 'user not found'); return }
          if (closed) return

          userId = user.id
          sessionToken = msg.token
          telegramUserId = session.telegramUserId
          authed = true
          this.socketUsers.set(ws, userId)
          clearTimeout(authTimeout)

          // Find tables this user is seated at
          const seatedAt = [...this.rooms.values()]
            .filter(r => r.isSeated(userId!))
            .map(r => r.tableId)

          // Fetch display names for everyone at the user's tables
          const allUserIds = [...new Set(
            seatedAt.flatMap(tid => this.rooms.get(tid)?.getSeatedUserIds() ?? []),
          )]
          const names: Record<string, { firstName: string | null; username: string | null; photoUrl: string | null }> = {}
          if (allUserIds.length > 0) {
            const { rows } = await this.deps.pool.query<{ id: string; first_name: string | null; username: string | null; photo_url: string | null; telegram_id: string }>(
              'SELECT id, first_name, username, photo_url, telegram_id FROM users WHERE id = ANY($1)',
              [allUserIds],
            )
            for (const row of rows) names[row.id] = { firstName: row.first_name, username: row.username, photoUrl: row.photo_url ?? null }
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
        if (!currentSession || currentSession.telegramUserId !== telegramUserId) {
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
    })

    ws.on('close', () => {
      closed = true
      this.socketLiveness.delete(ws)
      this.socketUsers.delete(ws)
      clearTimeout(authTimeout)
      if (userId) {
        for (const room of this.rooms.values()) room.leave(userId!, ws)
      }
    })

    ws.on('error', (err) => {
      this.deps.log.error({ err }, 'WebSocket error')
    })
  }
}
