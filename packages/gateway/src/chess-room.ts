import type { WebSocket } from 'ws'
import type { Pool } from 'pg'
import type { ChessState } from '@poker/chess'
import { applyMove, chooseBotMove, resign, offerDraw, acceptDraw, declineDraw, tick, getViewFor, toPgn, isOver } from '@poker/chess'
import { notify } from '@poker/ledger'
import type { ChessMatchService, Logger } from './types.js'

export class ChessRoom {
  private readonly sockets = new Map<string, Set<WebSocket>>()
  private readonly timer: NodeJS.Timeout
  private pending = Promise.resolve()
  private busy = false
  private destroyed = false
  private lastBroadcast = 0
  private botMoveAt: number | undefined

  constructor(
    public readonly matchId: string,
    private state: ChessState,
    private readonly pool: Pool,
    private readonly matchService: ChessMatchService,
    private readonly log: Logger,
    private readonly onDestroy: (matchId: string) => void,
  ) {
    this.scheduleBotMove()
    this.timer = setInterval(() => this.advanceClock(), 250)
    if (isOver(this.state)) this.enqueue(() => this.finish())
  }

  join(userId: string, ws: WebSocket): void {
    if (!this.isPlayer(userId) || this.destroyed) return
    if (!this.sockets.has(userId)) this.sockets.set(userId, new Set())
    this.sockets.get(userId)!.add(ws)
    if (!isOver(this.state)) this.sendView(userId, ws)
  }

  leave(userId: string, ws: WebSocket): void {
    const set = this.sockets.get(userId)
    if (!set) return
    set.delete(ws)
    if (set.size === 0) this.sockets.delete(userId)
  }

  isPlayer(userId: string): boolean {
    const { whiteUserId, blackUserId } = this.state.config
    return userId !== this.state.config.botUserId && (userId === whiteUserId || userId === blackUserId)
  }

  getPlayerIds(): string[] {
    return [this.state.config.whiteUserId, this.state.config.blackUserId]
  }

  handleMove(userId: string, from: string, to: string, promotion?: string): void {
    this.act(userId, (state, now) => {
      const result = applyMove(state, from + to + (promotion ?? ''), userId, now)
      if (result.ok) return result.state
      this.reject(userId, result.reason)
      return state
    })
  }

  handleResign(userId: string): void {
    this.act(userId, state => resign(state, userId))
  }

  handleDrawOffer(userId: string): void {
    if (!this.state.config.botUserId) this.act(userId, state => offerDraw(state, userId))
  }

  handleDrawAccept(userId: string): void {
    this.act(userId, state => acceptDraw(state, userId))
  }

  handleDrawDecline(userId: string): void {
    this.act(userId, state => declineDraw(state, userId))
  }

  private act(userId: string, action: (state: ChessState, now: number) => ChessState): void {
    if (!this.isPlayer(userId)) return
    const now = Date.now()
    this.enqueue(async () => {
      if (isOver(this.state)) return
      const current = tick(this.state, now)
      const next = isOver(current) ? current : action(current, now)
      if (next !== current || isOver(next)) await this.commit(next)
    }, userId)
  }

  private enqueue(task: () => Promise<void>, userId?: string): void {
    this.pending = this.pending.then(async () => {
      if (this.destroyed) return
      this.busy = true
      try {
        await task()
      } catch (err) {
        this.log.error({ err, matchId: this.matchId }, 'Chess room operation failed')
        if (userId) this.reject(userId, 'Could not save the action. Please try again.')
      } finally {
        this.busy = false
      }
    })
  }

  private advanceClock(): void {
    if (this.destroyed || this.busy || isOver(this.state)) return
    const now = Date.now()
    const next = tick(this.state, now)
    if (isOver(next)) {
      this.enqueue(() => this.commit(next))
    } else {
      this.state = next
      if (now - this.lastBroadcast >= 1_000) this.broadcastView()
      if (this.botMoveAt !== undefined && now >= this.botMoveAt) this.playBotMove()
    }
  }

  private scheduleBotMove(): void {
    const { config, turn } = this.state
    const nextUser = turn === 'white' ? config.whiteUserId : config.blackUserId
    this.botMoveAt = !isOver(this.state) && nextUser === config.botUserId ? Date.now() + 500 : undefined
  }

  private playBotMove(): void {
    this.botMoveAt = undefined
    this.enqueue(async () => {
      const { botUserId } = this.state.config
      if (!botUserId || isOver(this.state)) return
      try {
        const move = chooseBotMove(this.state.fen)
        if (!move) return
        const now = Date.now()
        const current = tick(this.state, now)
        if (isOver(current)) await this.commit(current)
        else {
          const result = applyMove(current, move, botUserId, now)
          if (result.ok) await this.commit(result.state)
        }
      } finally {
        this.scheduleBotMove()
      }
    })
  }

  private async commit(next: ChessState): Promise<void> {
    const updated = await this.pool.query(
      `UPDATE room_registry SET chess_state = $2, updated_at = now()
       WHERE table_id = $1 AND game_type = 'chess' AND status = 'running'`,
      [this.matchId, JSON.stringify(next)],
    )
    if (!updated.rowCount) {
      this.destroy()
      return
    }
    this.state = next
    this.scheduleBotMove()
    if (isOver(next)) await this.finish()
    else this.broadcastView()
  }

  private broadcastView(): void {
    this.lastBroadcast = Date.now()
    for (const [userId, sockets] of this.sockets) {
      const msg = this.viewMessage(userId)
      for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(msg)
    }
  }

  private viewMessage(userId: string): string {
    return JSON.stringify({ type: 'chess_state', matchId: this.matchId, view: getViewFor(this.state, userId) })
  }

  private sendView(userId: string, ws: WebSocket): void {
    if (ws.readyState === ws.OPEN) ws.send(this.viewMessage(userId))
  }

  private reject(userId: string, reason: string): void {
    const msg = JSON.stringify({ type: 'chess_rejected', matchId: this.matchId, reason })
    for (const ws of this.sockets.get(userId) ?? []) if (ws.readyState === ws.OPEN) ws.send(msg)
  }

  broadcast(msg: string): void {
    for (const sockets of this.sockets.values()) {
      for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(msg)
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    await this.pending
    this.destroy()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    clearInterval(this.timer)
    this.sockets.clear()
    this.onDestroy(this.matchId)
  }

  private async finish(): Promise<void> {
    const { result, config, moves, fen } = this.state
    if (!result) throw new Error('Finished chess game has no result')
    const reason = this.state.resultReason ?? this.state.status
    const winnerId = result === 'draw' ? null : result === 'white' ? config.whiteUserId : config.blackUserId

    try {
      await this.pool.query(
        `INSERT INTO chess_histories (match_id, pgn, event_log, final_fen, result)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (match_id) DO NOTHING`,
        [this.matchId, toPgn(this.state), JSON.stringify(moves), fen, JSON.stringify({ winner: result, reason })],
      )
      await this.matchService.recordResult(this.matchId, result, winnerId, reason)
      await this.matchService.completeRoom(this.matchId)
      // ponytail: settle escrow on-chain if configured; failure logged but doesn't block
      await this.matchService.settleEscrow?.(this.matchId)
        .catch(err => this.log.error({ err, matchId: this.matchId }, 'Chess escrow settlement failed — manual review needed'))
      this.broadcastView()
    } catch (err) {
      this.log.error({ err, matchId: this.matchId }, 'Error recording chess match result')
      await this.matchService.failRoom(this.matchId)
        .catch(failure => this.log.error({ failure, matchId: this.matchId }, 'Failed to mark chess room needs_review'))
      this.broadcast(JSON.stringify({ type: 'chess_settlement_pending', matchId: this.matchId }))
      await notify({ tableId: this.matchId, sngId: this.matchId, reason: 'chess match result could not be recorded' })
        .catch(failure => this.log.error({ failure, matchId: this.matchId }, 'Failed to send chess settlement alert'))
    } finally {
      this.destroy()
    }
  }
}
