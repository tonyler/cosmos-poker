import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { TableConfig, TableState, GameEvent, PlayerState } from '@poker/table'
import { createTable, applyAction, tick, getViewFor, toJSON, fromJSON } from '@poker/table'
import { notify } from '@poker/ledger'
import type { SngService, Logger, TournamentHooks } from './types.js'

const SNAPSHOT_INTERVAL_MS = 5_000
const TICK_INTERVAL_MS = 250
const DISCONNECT_GRACE_MS = 10_000
// Keep recovery state through a prolonged gateway outage. Completed rooms are
// removed by normal Redis expiry, while active rooms overwrite this key every
// five seconds.
const SNAPSHOT_TTL_SECONDS = 24 * 60 * 60

export class Room {
  private state: TableState
  private readonly sockets = new Map<string, Set<WebSocket>>()  // userId → Set<ws>
  private readonly tickTimer: NodeJS.Timeout
  private readonly snapshotTimer: NodeJS.Timeout
  private resultRecorded = false
  private destroyed = false
  private lastBroadcastSeq: number // how many events have been broadcast so far
  private lastLoggedSeq: number    // how many events have been logged so far
  private lastTurnNotified: { userId: string; handNumber: number } | null = null
  private disconnectGrace: { userId: string; handNumber: number; deadline: number } | null = null

  // ── Tournament transfer queues ─────────────────────────────────────────────
  // Populated externally by the gateway; applied at next_hand boundary.
  private pendingRemovals = new Map<string, string>()  // userId → transferId
  private pendingAdditions: { userId: string; seatIndex: number; chips: number; transferId: string }[] = []

  constructor(
    public readonly tableId: string,
    private readonly sngId: string,
    config: TableConfig,
    private readonly pool: Pool,
    private readonly redis: import('ioredis').Redis,
    private readonly sngService: SngService,
    private readonly log: Logger,
    private readonly onDestroy: (tableId: string) => void,
    snapshot?: string,
    private readonly tournamentHooks?: TournamentHooks,
  ) {
    this.state = snapshot ? fromJSON(snapshot) : createTable(config, Date.now())
    // A join receives a complete state snapshot. Never replay pre-existing
    // events after creation or crash recovery.
    this.lastBroadcastSeq = this.state.events.length
    this.lastLoggedSeq = this.state.events.length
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
    if (set.size === 0) {
      this.sockets.delete(userId)
      // A short grace period makes mobile network/background transitions less
      // punishing while preserving a bounded turn time for the opponent.
      if (this.state.actingUserId === userId && this.state.actingDeadline !== null) {
        const previousGrace = this.disconnectGrace
        const alreadyGranted = previousGrace?.userId === userId &&
          previousGrace.handNumber === this.state.handNumber &&
          previousGrace.deadline === this.state.actingDeadline
        if (!alreadyGranted) {
          const grace = Math.min(DISCONNECT_GRACE_MS, this.state.turnTimeoutMs)
          const deadline = Math.max(this.state.actingDeadline, Date.now() + grace)
          this.state = { ...this.state, actingDeadline: deadline }
          this.disconnectGrace = { userId, handNumber: this.state.handNumber, deadline }
        }
        this.notifyDisconnectedTurn()
      }
    }
  }

  /** Handle an action from a connected user. userId is always from the socket, never the message. */
  async handleAction(userId: string, action: string, amount?: number): Promise<void> {
    const result = applyAction(this.state, { userId, action: action as any, amount }, Date.now())
    if (!result.ok) {
      this.sendToUser(userId, JSON.stringify({ type: 'rejected', reason: result.reason }))
      return
    }
    this.state = result.state
    // Apply tournament boundary actions when the player's action ended the hand.
    // The tick() check handles timeout-initiated hand ends; this handles action-initiated ones.
    if (this.tournamentHooks && this.state.transition?.kind === 'next_hand') {
      if (this.hasPendingTransfers()) this.applyPendingTransfers()
      void this.syncBlindLevel()
    }
    // A customer action is not acknowledged until recovery state has been
    // durably handed to Redis. This closes the previous five-second loss window.
    await this.saveSnapshot()
    this.broadcastViews()
    void this.syncEliminations()
    void this.checkFinished()
  }

  /** Send a state snapshot only to this socket (used by legacy resume clients). */
  sendViewToSocket(userId: string, ws: WebSocket): void {
    this.sendView(userId, ws)
  }

  isSeated(userId: string): boolean {
    return this.state.players.some(p => p.userId === userId && p.status !== 'eliminated')
  }

  getSeq(): number {
    return this.state.events.length
  }

  /** Returns active (non-eliminated) players and their current chip counts. */
  getActivePlayers(): { userId: string; chips: number }[] {
    return this.state.players
      .filter(p => p.status !== 'eliminated')
      .map(p => ({ userId: p.userId, chips: p.stack }))
  }

  /** Schedule a player for removal at the next next_hand boundary.
   *  The player's chips are returned via TournamentHooks.onTransferRemoved. */
  scheduleRemoval(userId: string, transferId: string): void {
    this.pendingRemovals.set(userId, transferId)
  }

  /** Schedule a player to be added at the next next_hand boundary. */
  scheduleAddition(userId: string, seatIndex: number, chips: number, transferId: string): void {
    this.pendingAdditions.push({ userId, seatIndex, chips, transferId })
  }

  /** Find the lowest seat index not occupied by an active player. */
  getNextAvailableSeat(): number {
    const activeSeats = new Set(
      this.state.players.filter(p => p.status !== 'eliminated').map(p => p.seatIndex),
    )
    for (let i = 0; i < 9; i++) {
      if (!activeSeats.has(i)) return i
    }
    throw new Error(`No available seat at table ${this.tableId}`)
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private tick(): void {
    if (this.destroyed) return
    const newState = tick(this.state, Date.now())
    // tick() returns the same reference if nothing changed
    if (newState === this.state) return
    this.state = newState
    // Apply transfers and sync blind level at next_hand — safe point between hands
    if (this.tournamentHooks && this.state.transition?.kind === 'next_hand') {
      if (this.hasPendingTransfers()) this.applyPendingTransfers()
      void this.syncBlindLevel()
    }
    void this.saveSnapshot()
    this.broadcastViews()
    void this.syncEliminations()
    void this.checkFinished()
  }

  private hasPendingTransfers(): boolean {
    return this.pendingRemovals.size > 0 || this.pendingAdditions.length > 0
  }

  /** Apply queued removals and additions to the table state.
   *  Must only be called when state.transition.kind === 'next_hand'. */
  private applyPendingTransfers(): void {
    let players = [...this.state.players]

    // Process removals first so freed seats can be reused by additions
    for (const [userId, transferId] of this.pendingRemovals) {
      const p = players.find(pl => pl.userId === userId && pl.status !== 'eliminated')
      if (!p) { this.pendingRemovals.delete(userId); continue }
      players = players.filter(pl => pl.userId !== userId)
      this.pendingRemovals.delete(userId)
      this.tournamentHooks!.onTransferRemoved(transferId, userId, p.stack)
        .catch(err => this.log.error({ err, tableId: this.tableId, userId }, 'onTransferRemoved failed'))
    }

    for (const { userId, seatIndex, chips, transferId } of this.pendingAdditions) {
      // Remove any eliminated player occupying that seat before adding the arrival
      players = players.filter(p => !(p.seatIndex === seatIndex && p.status === 'eliminated'))
      const newPlayer: PlayerState = {
        userId, seatIndex, stack: chips,
        holeCards: [], status: 'active', currentBet: 0, totalInvested: 0,
      }
      players = [...players, newPlayer]
      this.tournamentHooks!.onTransferAdded(transferId, userId)
        .catch(err => this.log.error({ err, tableId: this.tableId, userId }, 'onTransferAdded failed'))
    }
    this.pendingAdditions = []

    this.state = { ...this.state, players }
  }

  /** Sync blinds from the shared tournament clock at next_hand boundary. */
  private async syncBlindLevel(): Promise<void> {
    try {
      const { level, levelStartedAt } = await this.tournamentHooks!.getBlindLevel()
      if (level !== this.state.blindLevel) {
        this.state = { ...this.state, blindLevel: level, levelStartedAt }
      }
    } catch (err) {
      this.log.warn({ err, tableId: this.tableId }, 'Failed to sync tournament blind level')
    }
  }

  private broadcastViews(): void {
    // New events since the last broadcast
    const newEvents = this.state.events.slice(this.lastBroadcastSeq)
    this.lastBroadcastSeq = this.state.events.length

    for (const [userId, wsSet] of this.sockets) {
      const view = getViewFor(this.state, userId)
      const stateMsg = JSON.stringify({
        type: 'state',
        tableId: this.tableId,
        seq: this.state.events.length,
        view,
      })
      for (const ws of wsSet) {
        if (ws.readyState !== ws.OPEN) continue
        // Send per-user filtered events BEFORE the state snapshot
        for (const event of newEvents) {
          const filtered = filterEventFor(event, userId, this.state)
          if (filtered === null) continue  // suppressed for this recipient
          ws.send(JSON.stringify({ type: 'event', tableId: this.tableId, seq: event.seq, event: filtered }))
        }
        ws.send(stateMsg)
      }
    }

    this.logNewEvents()

    this.notifyDisconnectedTurn()
  }

  private notifyDisconnectedTurn(): void {
    // Turn notification for disconnected players
    const { actingUserId, handNumber } = this.state
    if (actingUserId && !this.sockets.has(actingUserId)) {
      const notified = this.lastTurnNotified
      if (!notified || notified.userId !== actingUserId || notified.handNumber !== handNumber) {
        this.lastTurnNotified = { userId: actingUserId, handNumber }
        this.redis.publish('poker:turn:notify', JSON.stringify({
          sngId: this.sngId, tableId: this.tableId, userId: actingUserId, handNumber,
        })).catch(() => {})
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

    // ── Tournament mode: delegate to coordinator; don't record SNG results here ─
    if (this.tournamentHooks) {
      try {
        await this.persistHistory()
        const winner = this.state.players.find(p => p.status !== 'eliminated')
        await this.tournamentHooks.onTableFinished(
          this.tableId,
          { userId: winner!.userId, chips: winner!.stack },
        )
      } catch (err) {
        this.log.error({ err, tableId: this.tableId }, 'Tournament table finished callback failed')
        await this.sngService.failRoom(this.tableId)
          .catch(e => this.log.error({ err: e, tableId: this.tableId }, 'Failed to mark room needs_review'))
        await notify({ tableId: this.tableId, sngId: this.sngId, reason: 'tournament table could not settle' })
          .catch(() => {})
      }
      // Notify players — they will receive a table_transfer or tournament_finished message separately
      const msg = JSON.stringify({ type: 'finished', tableId: this.tableId, placements: this.state.finishPlacements })
      for (const [, wsSet] of this.sockets) {
        for (const ws of wsSet) { if (ws.readyState === ws.OPEN) ws.send(msg) }
      }
      this.onDestroy(this.tableId)
      return
    }

    // ── SNG mode: original single-table flow ────────────────────────────────
    try {
      // 1. Persist history (must happen before recordResults for crash recovery)
      await this.persistHistory()

      // 2. Record results
      await this.sngService.recordResults(this.sngId, this.state.finishPlacements)

      // 2b. Publish finished event for bot
      await this.redis.publish('poker:sng:finished', JSON.stringify({
        sngId: this.sngId,
        placements: this.state.finishPlacements,
      })).catch(() => {})

      // 3. Mark room as finished in registry
      await this.sngService.completeRoom(this.tableId)
    } catch (err) {
      this.log.error({ err, tableId: this.tableId }, 'Error recording table results')
      await this.sngService.failRoom(this.tableId)
        .catch((updateErr) => this.log.error({ err: updateErr, tableId: this.tableId }, 'Failed to mark room needs_review'))
      await notify({ tableId: this.tableId, sngId: this.sngId, reason: 'table results could not be recorded' })
        .catch((notifyErr) => this.log.error({ err: notifyErr, tableId: this.tableId }, 'Failed to send settlement alert'))
      // Do not tell players the tournament is settled when payouts may be absent.
      for (const [, wsSet] of this.sockets) {
        for (const ws of wsSet) {
          if (ws.readyState === ws.OPEN) ws.close(1011, 'settlement requires review')
        }
      }
      this.sockets.clear()
      this.onDestroy(this.tableId)
      return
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

  private async syncEliminations(): Promise<void> {
    for (const placement of this.state.finishPlacements) {
      try {
        if (this.tournamentHooks) {
          // In tournament mode, record cross-table elimination; finish_place is assigned at tournament end
          await this.tournamentHooks.onElimination(placement.userId, this.tableId)
        } else {
          await this.sngService.markEliminated(this.sngId, placement.userId, placement.place)
        }
      } catch (err) {
        this.log.error({ err, tableId: this.tableId, userId: placement.userId }, 'Failed to persist elimination')
      }
    }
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

  private logNewEvents(): void {
    const newEvents = this.state.events.slice(this.lastLoggedSeq)
    if (newEvents.length === 0) return
    this.lastLoggedSeq = this.state.events.length
    for (const e of newEvents) {
      this.log.info(
        { tableId: this.tableId, sngId: this.sngId, hand: this.state.handNumber, seq: e.seq, userId: e.userId ?? null, ...e.payload },
        e.type,
      )
    }
  }

  private async saveSnapshot(): Promise<void> {
    if (this.destroyed) return
    try {
      await this.redis.set(
        `room:snapshot:${this.tableId}`,
        toJSON(this.state),
        'EX',
        SNAPSHOT_TTL_SECONDS,
      )
    } catch (err) {
      this.log.warn({ err, tableId: this.tableId }, 'Failed to save room snapshot')
    }
  }

  getSeatedUserIds(): string[] {
    return this.state.players.map(p => p.userId)
  }

  destroy(): void {
    this.destroyed = true
    clearInterval(this.tickTimer)
    clearInterval(this.snapshotTimer)
  }
}

export function filterEventFor(event: GameEvent, userId: string, state: TableState): GameEvent | null {
  if (event.type === 'cards_dealt') {
    if (event.userId === userId) return event
    // Other players get a redacted form: just the card count, no values
    const cards = event.payload.cards as unknown[]
    return { ...event, payload: { cardCount: cards.length } }
  }
  if (event.type === 'seed_reveal') {
    // Belt: street must be at hand-end
    const streetOk = state.street === 'showdown' || state.street === 'finished'
    // Braces: a pot_awarded exists in the current hand (after the last hand_start)
    const evts = state.events; const lastHandStart = evts[evts.map(e => e.type).lastIndexOf('hand_start')]
    const hasPotAwarded = lastHandStart != null &&
      state.events.some(e => e.type === 'pot_awarded' && e.seq > lastHandStart.seq)
    if (!streetOk && !hasPotAwarded) return null
  }
  return event
}
