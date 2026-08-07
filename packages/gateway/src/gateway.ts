import { WebSocketServer } from 'ws'
import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { resolveSession } from '@poker/auth'
import { getUserByTelegramId } from '@poker/ledger'
import { ClientMessage } from './types.js'
import type { SngService, Logger } from './types.js'
import { Room } from './room.js'
import type { TableConfig } from '@poker/table'

const AUTH_TIMEOUT_MS = 5_000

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

  constructor(private readonly deps: GatewayDeps) {
    this.wss = new WebSocketServer({ port: deps.port ?? 0 })
    this.wss.on('connection', ws => this.handleConnection(ws))
  }

  /** Create a new Room for a table that just started. */
  createRoom(tableId: string, sngId: string, config: TableConfig): Room {
    const room = new Room(
      tableId,
      sngId,
      config,
      this.deps.pool,
      this.deps.redis,
      this.deps.sngService,
      this.deps.log,
      (id) => this.rooms.delete(id),
    )
    this.rooms.set(tableId, room)
    return room
  }

  getRoom(tableId: string): Room | undefined {
    return this.rooms.get(tableId)
  }

  async close(): Promise<void> {
    for (const room of this.rooms.values()) room.destroy()
    this.rooms.clear()
    await new Promise<void>((res, rej) => this.wss.close(e => e ? rej(e) : res()))
  }

  // ── Connection lifecycle ───────────────────────────────────────────────────

  private handleConnection(ws: WebSocket): void {
    let userId: string | null = null
    let authed = false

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

          const user = await getUserByTelegramId(BigInt(session.telegramUserId))
          if (!user) { ws.close(4005, 'user not found'); return }

          userId = user.id
          authed = true
          clearTimeout(authTimeout)

          // Find tables this user is seated at
          const seatedAt = [...this.rooms.values()]
            .filter(r => r.isSeated(userId!))
            .map(r => r.tableId)

          ws.send(JSON.stringify({ type: 'ready', tables: seatedAt }))

          // Join all rooms the user is seated at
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

        // CRITICAL: use socket's userId, never msg body's userId
        room.handleAction(userId, msg.action, msg.amount)
        return
      }

      // ── Resume ───────────────────────────────────────────────────────────
      if (msg.type === 'resume') {
        const room = this.rooms.get(msg.tableId)
        if (!room) return

        if (!room.isSeated(userId)) return

        // Join room if not already joined, then send full current view
        room.join(userId, ws)
        room.sendCurrentView(userId)
        return
      }
    })

    ws.on('close', () => {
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
