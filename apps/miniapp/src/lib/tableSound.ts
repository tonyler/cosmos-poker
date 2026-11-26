import { buildCue } from '../components/table/director.js'
import type { ActionType, ClientView, WsEvent } from '../types.js'
import { pokerSound, type Sound } from './sound.js'

const WARNING_MS = 5_000
const ACTION_SOUNDS: Record<ActionType, Sound> = {
  check: 'check', fold: 'fold', call: 'call', bet: 'bet', raise: 'raise', allin: 'allin',
}

interface TurnAlert {
  hand: number
  street: ClientView['street']
  actor: string
  deadline: number
  alerted: boolean
  warned: boolean
}

export class TableSound {
  private view?: ClientView
  private myUserId?: string
  private seq = -1
  private turn?: TurnAlert
  private warningTimer?: ReturnType<typeof setTimeout>
  private stageTimers = new Set<ReturnType<typeof setTimeout>>()
  private originalTitle?: string
  private live = false

  constructor(private readonly audio = pokerSound) {}

  reconnect() {
    this.live = false
    this.view = undefined
    clearTimeout(this.warningTimer)
    for (const timer of this.stageTimers) clearTimeout(timer)
    this.stageTimers.clear()
    this.updateTitle(false)
  }

  event(event: WsEvent) {
    if (!this.live || event.seq <= this.seq) return
    this.seq = event.seq
    if (event.type !== 'action') return
    const action = event.payload.action
    if (this.turn?.actor === event.userId) {
      this.turn = undefined
      clearTimeout(this.warningTimer)
      this.updateTitle(false)
    }
    if (event.userId === this.myUserId && event.payload.automatic === 'timeout') {
      if (this.audio.play('timeout', 'alerts')) return
    }
    if (typeof action === 'string' && Object.prototype.hasOwnProperty.call(ACTION_SOUNDS, action)) {
      this.audio.play(ACTION_SOUNDS[action as ActionType], 'table')
    }
  }

  snapshot(view: ClientView, nextSeq: number) {
    const previous = this.view
    const reconnecting = !this.live
    this.view = view
    this.myUserId = view.myUserId
    this.live = true
    this.seq = reconnecting ? nextSeq - 1 : Math.max(this.seq, nextSeq - 1)

    const { actingDeadline, actingUserId, handNumber, myUserId, street } = view
    if (view.status === 'running' && actingUserId === myUserId && actingDeadline !== null && !view.sittingOut) {
      const turn = this.turn
      if (turn && turn.hand === handNumber && turn.street === street && turn.actor === actingUserId &&
          (!reconnecting || turn.deadline >= Date.now() || turn.deadline === actingDeadline)) {
        turn.deadline = actingDeadline
      } else {
        this.turn = { hand: handNumber, street, actor: actingUserId, deadline: actingDeadline, alerted: false, warned: false }
      }
    } else {
      this.turn = undefined
    }
    this.refreshTurn()

    if (previous) this.stage(previous, view, nextSeq)
  }

  refreshTurn = () => {
    clearTimeout(this.warningTimer)
    const turn = this.turn
    const remaining = (turn?.deadline ?? 0) - Date.now()
    this.updateTitle(this.live && remaining > 0)
    if (!this.live || !turn || remaining <= 0) return

    if (!turn.alerted && this.audio.play('turn', 'alerts')) {
      turn.alerted = true
      // A player arriving during the warning window gets the turn chime once.
      if (remaining <= WARNING_MS) turn.warned = true
    }
    if (remaining <= WARNING_MS) {
      if (!turn.warned) turn.warned = this.audio.play('warning', 'alerts')
      this.warningTimer = setTimeout(this.refreshTurn, remaining)
    } else {
      this.warningTimer = setTimeout(this.refreshTurn, remaining - WARNING_MS)
    }
  }

  private stage(previous: ClientView, view: ClientView, seq: number) {
    if (document.hidden) return
    const cue = buildCue(previous, view, seq)
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const schedule = (sound: Sound, delay = 0) => {
      if (delay <= 0) {
        this.audio.play(sound, 'table')
        return
      }
      const timer = setTimeout(() => {
        this.stageTimers.delete(timer)
        this.audio.play(sound, 'table')
      }, delay)
      this.stageTimers.add(timer)
    }

    if (previous.blindLevel.level !== view.blindLevel.level) schedule('level')
    if (cue.newHand) {
      schedule('shuffle')
      schedule('blinds', reduced ? 150 : Math.max(0, cue.potCount - 120))
    }
    const deals = [...Object.values(cue.holeCards).flat(), ...Object.values(cue.board)].sort((a, b) => a - b)
    deals.forEach((delay, index) => schedule('deal', reduced ? 60 * index : delay))
    const reveals = Object.values(cue.reveal)
    if (reveals.length) schedule('reveal', reduced ? 0 : Math.min(...reveals))
    if (cue.potLeave !== null) {
      schedule((view.roundAwards?.length ?? 0) > 1 ? 'split' : 'pot', reduced ? 160 : cue.potLeave)
      if (cue.floats.some((award) => award.userId === view.myUserId)) {
        schedule('win', reduced ? 350 : cue.stack[view.myUserId])
      }
    }
    const before = previous.players.find((player) => player.userId === view.myUserId)
    const after = view.players.find((player) => player.userId === view.myUserId)
    const eliminated = before?.status !== 'eliminated' && after?.status === 'eliminated' && after.finishPlace !== 1
    if (eliminated) schedule('eliminated', cue.potLeave === null ? 0 : reduced ? 350 : cue.end)
    else if (previous.status === 'running' && view.status === 'finished' &&
             !cue.floats.some((award) => award.userId === view.myUserId)) {
      schedule(after?.finishPlace === 1 ? 'win' : 'finish', cue.potLeave === null ? 0 : reduced ? 350 : cue.end)
    }
  }

  private updateTitle(active: boolean) {
    if (active && this.originalTitle === undefined) {
      this.originalTitle = document.title
      document.title = `Your turn · ${this.originalTitle}`
    } else if (!active && this.originalTitle !== undefined) {
      document.title = this.originalTitle
      this.originalTitle = undefined
    }
  }
}
