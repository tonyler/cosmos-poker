import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { TableConfig, TableState } from '@poker/table'
import { createTable, applyAction, tick, getViewFor, toJSON } from '@poker/table'
import type { SngService, Logger } from './types.js'

const SNAPSHOT_INTERVAL_MS = 5_000
const TICK_INTERVAL_MS = 250

export class Room {
  private state: TableState
  private readonly sockets = new Map<string, Set<WebSocket>>()  // userId → Set<ws>
  private readonly tickTimer: NodeJS.Timeout
  private readonly snapshotTimer: NodeJS.Timeout
  private resultRecorded = false
  private destroyed = false

  constructor(
    public readonly tableId: string,
    private readonly sngId: string,
    config: TableConfig,
    private readonly pool: Pool,
    private readonly redis: import('ioredis').Redis,
    private readonly sngService: SngService,
    private readonly log: Logger,
    private readonly onDestroy: (tableId: string) => void,
  ) {
    this.state = createTable(config, Date.now())
    this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL_MS)
    this.snapshotTimer = setInterval(() => this.saveSnapshot(), SNAPSHOT_INTERVAL_MS)
  }

  /** Add a socket to this room. Send current view immediately. */
  join(userId: string, ws: WebSocket): void {
    if (!this.sockets.has(userId)) this.sockets.set(userId, new Set())
    this.sockets.get(userId)!.add(ws)
    this.sendView(userId, ws)
  }

  /** Remove a socket. Does NOT fold the player — the tick timer handles it. */
  leave(userId: string, ws: WebSocket): void {
    const set = this.sockets.get(userId)
    if (!set) return
    set.delete(ws)
    if (set.size === 0) this.sockets.delete(userId)
  }

  /** Handle an action from a connected user. userId is always from the socket, never the message. */
  handleAction(userId: string, action: string, amount?: number): void {
    const result = applyAction(this.state, { userId, action: action as any, amount }, Date.now())
    if (!result.ok) {
      this.sendToUser(userId, JSON.stringify({ type: 'rejected', reason: result.reason }))
      return
    }
    this.state = result.state
    this.broadcastViews()
    void this.checkFinished()
  }

  /** Send current full view to a specific user (for resume). */
  sendCurrentView(userId: string): void {
    const wsSet = this.sockets.get(userId)
    if (!wsSet) return
    for (const ws of wsSet) this.sendView(userId, ws)
  }

  isSeated(userId: string): boolean {
    return this.state.players.some(p => p.userId === userId && p.status !== 'eliminated')
  }

  getSeq(): number {
    return this.state.events.length
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private tick(): void {
    if (this.destroyed) return
    const newState = tick(this.state, Date.now())
    // tick() returns the same reference if nothing changed
    if (newState === this.state) return
    this.state = newState
    this.broadcastViews()
    void this.checkFinished()
  }

  private broadcastViews(): void {
    for (const [userId, wsSet] of this.sockets) {
      const view = getViewFor(this.state, userId)
      const msg = JSON.stringify({
        type: 'state',
        tableId: this.tableId,
        seq: this.state.events.length,
        view,
      })
      for (const ws of wsSet) {
        if (ws.readyState === ws.OPEN) ws.send(msg)
      }
    }
  }

  private sendView(userId: string, ws: WebSocket): void {
    const view = getViewFor(this.state, userId)
    const msg = JSON.stringify({
      type: 'state',
      tableId: this.tableId,
      seq: this.state.events.length,
      view,
    })
    if (ws.readyState === ws.OPEN) ws.send(msg)
  }

  private sendToUser(userId: string, msg: string): void {
    const wsSet = this.sockets.get(userId)
    if (!wsSet) return
    for (const ws of wsSet) {
      if (ws.readyState === ws.OPEN) ws.send(msg)
    }
  }

  private async checkFinished(): Promise<void> {
    if (this.state.status !== 'finished' || this.resultRecorded) return
    this.resultRecorded = true
    this.destroyed = true

    clearInterval(this.tickTimer)
    clearInterval(this.snapshotTimer)

    try {
      // 1. Persist history (must happen before recordResults for crash recovery)
      await this.persistHistory()

      // 2. Record results
      await this.sngService.recordResults(this.sngId, this.state.finishPlacements)

      // 3. Mark room as finished in registry
      await this.pool.query(
        `UPDATE room_registry SET status = 'finished', updated_at = now() WHERE table_id = $1`,
        [this.tableId],
      )
    } catch (err) {
      this.log.error({ err, tableId: this.tableId }, 'Error recording table results')
    }

    // 4. Notify all connected players
    const msg = JSON.stringify({
      type: 'finished',
      tableId: this.tableId,
      placements: this.state.finishPlacements,
    })
    for (const [, wsSet] of this.sockets) {
      for (const ws of wsSet) {
        if (ws.readyState === ws.OPEN) ws.send(msg)
      }
    }

    // 5. Teardown
    this.onDestroy(this.tableId)
  }

  private async persistHistory(): Promise<void> {
    await this.pool.query(
      `INSERT INTO hand_histories (sng_id, table_id, event_log, final_state, placements)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (table_id) DO NOTHING`,
      [
        this.sngId,
        this.tableId,
        JSON.stringify(this.state.events),
        toJSON(this.state),
        JSON.stringify(this.state.finishPlacements),
      ],
    )
  }

  private async saveSnapshot(): Promise<void> {
    if (this.destroyed) return
    try {
      await this.redis.set(
        `room:snapshot:${this.tableId}`,
        toJSON(this.state),
        'EX',
        300,  // 5 minutes
      )
    } catch (err) {
      this.log.warn({ err, tableId: this.tableId }, 'Failed to save room snapshot')
    }
  }

  /** For testing: force a state snapshot to Redis immediately. */
  async forceSnapshot(): Promise<void> {
    await this.saveSnapshot()
  }

  destroy(): void {
    this.destroyed = true
    clearInterval(this.tickTimer)
    clearInterval(this.snapshotTimer)
  }
}
