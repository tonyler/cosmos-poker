import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { TableConfig, TableState, GameEvent } from '@poker/table'
import { createTable, applyAction, tick, getViewFor, toJSON, fromJSON, markPresent } from '@poker/table'
import { notify } from '@poker/ledger'
import type { SngService, Logger } from './types.js'

const SNAPSHOT_INTERVAL_MS = 5_000
const TICK_INTERVAL_MS = 250
// ponytail: DISCONNECT_GRACE_MS removed; disconnecting no longer extends deadlines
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
  // ponytail: vote state lives in memory only; cleared on rejection, hand start, timeout, or room destroy
  private voteEnd: {
    proposer: string
    votes: Map<string, boolean>
    chipStacks: { userId: string; chips: number }[]  // snapshot at proposal time: settlement uses these, not live stacks
    payoutPreview: { userId: string; chips: number; payoutUatom: string }[]
    timeout: NodeJS.Timeout
  } | null = null
  // ponytail: 60s cooldown per room, upgrade to per-user if griefing persists
  private lastVoteProposalAt = 0
  private lastBroadcastSeq: number // how many events have been broadcast so far
  private lastLoggedSeq: number    // how many events have been logged so far
  private lastTurnNotified: { userId: string; handNumber: number } | null = null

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
  ) {
    this.state = snapshot ? fromJSON(snapshot) : createTable(config, Date.now())
    // A join receives a complete state snapshot. Never replay pre-existing
    // events after creation or crash recovery.
    this.lastBroadcastSeq = this.state.events.length
    this.lastLoggedSeq = this.state.events.length
    this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL_MS)
    this.snapshotTimer = setInterval(() => this.saveSnapshot(), SNAPSHOT_INTERVAL_MS)
    // Right away too: a recorded room without a snapshot then means it never
    // started, so recovery can start it instead of guessing.
    void this.saveSnapshot()
  }

  /** Add a socket to this room. Send current view immediately. */
  join(userId: string, ws: WebSocket): void {
    if (!this.sockets.has(userId)) this.sockets.set(userId, new Set())
    this.sockets.get(userId)!.add(ws)
    if (!this.markBack(userId)) this.sendView(userId, ws)
  }

  /** The player is here again: stop sitting them out. Returns whether anything changed. */
  markBack(userId: string): boolean {
    const next = markPresent(this.state, userId)
    if (next === this.state) return false
    this.state = next
    this.broadcastViews()
    void this.saveSnapshot()
    return true
  }

  /** Remove a socket. Does NOT fold the player: the tick timer handles it.
   * No deadline extension: disconnecting must never grant extra thinking time. */
  leave(userId: string, ws: WebSocket): void {
    const set = this.sockets.get(userId)
    if (!set) return
    set.delete(ws)
    if (set.size === 0) {
      this.sockets.delete(userId)
      if (this.state.actingUserId === userId && this.state.actingDeadline !== null) {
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

  // ── Vote to end ────────────────────────────────────────────────────────────

  private static VOTE_COOLDOWN_MS = 60_000  // 1 min between proposals
  private static VOTE_TIMEOUT_MS = 30_000   // 30s to vote before auto-cancel

  /** Propose ending the game early. Only between hands (no acting player). */
  async proposeEnd(userId: string): Promise<{ ok: boolean; reason?: string }> {
    if (this.destroyed || this.state.status !== 'running') return { ok: false, reason: 'not_running' }
    if (this.state.actingUserId !== null) return { ok: false, reason: 'mid_hand' }
    if (this.voteEnd) return { ok: false, reason: 'vote_active' }

    const now = Date.now()
    if (now - this.lastVoteProposalAt < Room.VOTE_COOLDOWN_MS) return { ok: false, reason: 'vote_cooldown' }

    const activePlayers = this.state.players.filter(p => p.status !== 'eliminated')
    if (activePlayers.length < 2) return { ok: false, reason: 'too_few_players' }
    if (!activePlayers.some(p => p.userId === userId)) return { ok: false, reason: 'not_active' }

    // Query prize pool for payout preview
    const { rows: [sng] } = await this.pool.query(
      'SELECT prize_pool_uatom FROM sngs WHERE id::text = $1',
      [this.sngId],
    )
    const prizePool = BigInt(sng?.prize_pool_uatom ?? '0')
    const chipStacks = activePlayers.map(p => ({ userId: p.userId, chips: p.stack }))
    const totalChips = chipStacks.reduce((sum, s) => sum + s.chips, 0)

    // Compute preview with remainder assigned to largest stack (matches recordEarlyEnd)
    const payoutPreview = chipStacks.map(s => ({
      userId: s.userId,
      chips: s.chips,
      payoutUatom: totalChips > 0
        ? String((prizePool * BigInt(s.chips)) / BigInt(totalChips))
        : '0',
    }))
    let previewTotal = payoutPreview.reduce((s, p) => s + BigInt(p.payoutUatom), 0n)
    const rem = prizePool - previewTotal
    if (rem > 0n) {
      const largest = payoutPreview.reduce((a, b) => b.chips > a.chips ? b : a)
      largest.payoutUatom = String(BigInt(largest.payoutUatom) + rem)
    }

    const votes = new Map<string, boolean>()
    votes.set(userId, true) // proposer auto-accepts

    // ponytail: 30s timeout, auto-cancel if not all voted
    const timeout = setTimeout(() => this.cancelVote(), Room.VOTE_TIMEOUT_MS)

    this.voteEnd = { proposer: userId, votes, chipStacks, payoutPreview, timeout }
    this.lastVoteProposalAt = now

    this.broadcast(JSON.stringify({
      type: 'vote_end_proposed',
      tableId: this.tableId,
      proposerId: userId,
      payoutPreview,
    }))

    return { ok: true }
  }

  /** Respond to an active vote. */
  async respondEnd(userId: string, accept: boolean): Promise<void> {
    if (!this.voteEnd) return
    const activePlayers = this.state.players.filter(p => p.status !== 'eliminated')
    if (!activePlayers.some(p => p.userId === userId)) return

    if (!accept) {
      this.cancelVote(userId)
      return
    }

    this.voteEnd.votes.set(userId, true)

    // Check if all active players voted yes
    const allVoted = activePlayers.every(p => this.voteEnd!.votes.get(p.userId) === true)
    if (!allVoted) return // still waiting

    // Unanimous: settle early using chip stacks snapshotted at proposal time
    const chipStacks = this.voteEnd.chipStacks
    clearTimeout(this.voteEnd.timeout)

    this.broadcast(JSON.stringify({
      type: 'vote_end_resolved', tableId: this.tableId, accepted: true,
    }))
    this.voteEnd = null

    // Reuse the finish flow: record early end then tear down
    this.resultRecorded = true
    this.destroyed = true
    clearInterval(this.tickTimer)
    clearInterval(this.snapshotTimer)

    try {
      // Compute full placements (active players ranked by chips + previously eliminated players)
      const sorted = [...chipStacks].sort((a, b) => b.chips - a.chips)
      const activePlacements: { userId: string; place: number }[] = []
      let place = 1
      for (let i = 0; i < sorted.length; i++) {
        if (i > 0 && sorted[i].chips < sorted[i - 1].chips) place = i + 1
        activePlacements.push({ userId: sorted[i].userId, place })
      }
      const activeIds = new Set(activePlacements.map((p) => p.userId))
      const placements = [
        ...activePlacements,
        ...this.state.finishPlacements.filter((p) => !activeIds.has(p.userId)),
      ].sort((a, b) => a.place - b.place)

      // Settle early end BEFORE writing hand_histories so a failure or crash cannot
      // leave an empty/incomplete hand_histories row that breaks recovery/admin settle.
      await this.sngService.recordEarlyEnd(this.sngId, chipStacks)
      await this.persistHistory(placements)
      await this.sngService.triggerAutoPayouts?.(this.sngId).catch(err =>
        this.log.error({ err, sngId: this.sngId }, 'Auto-payout failed after early end'),
      )

      // Publish for bots (same channel as normal finish)
      await this.redis.publish('poker:sng:finished', JSON.stringify({
        sngId: this.sngId, placements,
      })).catch(() => {})

      await this.sngService.completeRoom(this.tableId)

      this.broadcast(JSON.stringify({
        type: 'finished', tableId: this.tableId, placements,
      }))
    } catch (err) {
      this.log.error({ err, tableId: this.tableId }, 'Error recording early end results')
      await this.sngService.failRoom(this.tableId).catch(() => {})
      await notify({ tableId: this.tableId, sngId: this.sngId, reason: 'early end settlement failed' }).catch(() => {})
      for (const [, wsSet] of this.sockets) {
        for (const ws of wsSet) if (ws.readyState === ws.OPEN) ws.close(1011, 'settlement requires review')
      }
      this.sockets.clear()
    }
    this.onDestroy(this.tableId)
  }

  /** Cancel an active vote (timeout, decline, or hand started). */
  private cancelVote(declinedBy?: string): void {
    if (!this.voteEnd) return
    clearTimeout(this.voteEnd.timeout)
    this.broadcast(JSON.stringify({
      type: 'vote_end_resolved', tableId: this.tableId, accepted: false, declinedBy,
    }))
    this.voteEnd = null
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private tick(): void {
    if (this.destroyed) return
    const newState = tick(this.state, Date.now(), (userId) => !this.sockets.get(userId)?.size)
    // tick() returns the same reference if nothing changed
    if (newState === this.state) return
    this.state = newState
    // Cancel vote if a hand started (chips are now in motion)
    if (this.voteEnd && this.state.actingUserId !== null) this.cancelVote()
    void this.saveSnapshot()
    this.broadcastViews()
    void this.syncEliminations()
    void this.checkFinished()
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

  /** Send a message to everyone connected to this room. */
  broadcast(msg: string): void {
    for (const wsSet of this.sockets.values()) {
      for (const ws of wsSet) if (ws.readyState === ws.OPEN) ws.send(msg)
    }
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

      // 2b. Auto-payout winners to their deposit addresses (no-op for free games)
      await this.sngService.triggerAutoPayouts?.(this.sngId).catch(err =>
        this.log.error({ err, sngId: this.sngId }, 'Auto-payout failed: winners must be paid manually'),
      )

      // 2c. Publish finished event for bot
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
      // Do not tell players the game is settled when payouts may be absent.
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
    // Worst place first: a tournament places players in the order they go out.
    const placements = [...this.state.finishPlacements].sort((a, b) => b.place - a.place)
    for (const placement of placements) {
      try {
        await this.sngService.markEliminated(this.sngId, placement.userId, placement.place)
      } catch (err) {
        this.log.error({ err, tableId: this.tableId, userId: placement.userId }, 'Failed to persist elimination')
      }
    }
  }

  private async persistHistory(placements = this.state.finishPlacements): Promise<void> {
    await this.pool.query(
      `INSERT INTO hand_histories (sng_id, table_id, event_log, final_state, placements)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (table_id) DO NOTHING`,
      [
        this.sngId,
        this.tableId,
        JSON.stringify(this.state.events),
        toJSON(this.state),
        JSON.stringify(placements),
      ],
    )
  }

  private logNewEvents(): void {
    const newEvents = this.state.events.slice(this.lastLoggedSeq)
    if (newEvents.length === 0) return
    this.lastLoggedSeq = this.state.events.length
    for (const e of newEvents) {
      this.log.info(
        { tableId: this.tableId, sngId: this.sngId, hand: this.state.handNumber, seq: e.seq, userId: e.userId ?? null, ...sanitizeEventForLog(e) },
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

  /** Shutting down: keep the latest state so a restart resumes exactly here. */
  async stop(): Promise<void> {
    await this.saveSnapshot()
    this.destroy()
  }

  destroy(): void {
    this.destroyed = true
    clearInterval(this.tickTimer)
    clearInterval(this.snapshotTimer)
    if (this.voteEnd) {
      clearTimeout(this.voteEnd.timeout)
      this.broadcast(JSON.stringify({ type: 'vote_end_resolved', tableId: this.tableId, accepted: false }))
      this.voteEnd = null
    }
  }
}

export function sanitizeEventForLog(event: GameEvent): Record<string, unknown> {
  if (event.type === 'cards_dealt') {
    const cards = event.payload.cards
    return { cardCount: Array.isArray(cards) ? cards.length : 0 }
  }
  if (event.type === 'seed_reveal') {
    return { seedRedacted: true }
  }
  const { cards: _cards, seed: _seed, ...safePayload } = event.payload
  return safePayload
}

export function filterEventFor(event: GameEvent, userId: string, state: TableState): GameEvent | null {
  if (event.type === 'cards_dealt') {
    if (event.userId === userId) return event
    // Other players get a redacted form: just the card count, no values
    const cards = event.payload.cards as unknown[]
    return { ...event, payload: { cardCount: cards.length } }
  }
  if (event.type === 'seed_reveal') {
    // Never stream shuffle seeds over live WebSockets: a seed reconstructs every
    // dealt card in that hand, including folded/mucked hands.
    return null
  }
  return event
}
