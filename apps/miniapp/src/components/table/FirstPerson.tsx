// The table from your own chair: a 3D scene, with every word, card face you
// hold and control drawn by the page on top of it, so they stay sharp.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'framer-motion'
import type { ActionType, ClientPlayerView, ClientView, WsStatus } from '../../types.js'
import { ActionBar } from './ActionBar.js'
import { TimerRing } from './TimerRing.js'
import { Ambient } from '../../lounge/Ambient.js'
import { AnimatedNumber } from '../ui/AnimatedNumber.js'
import { CardFace } from '../ui/Card.js'
import { FlippingCard } from '../ui/FlippingCard.js'
import { pokerSound } from '../../lib/sound.js'
import { MS } from '../../lib/motion.js'
import type { Cue } from './director.js'
import { amountFromDrag, pushRange, snapPush, throwPower, type Push } from './three/push.js'
import type { Anchors, createTableScene, SceneModel, Screen } from './three/scene.js'
import './table3d.css'

// Height kept for the action rows; short screens use slimmer rows.
const RAIL = 172
const SHORT_RAIL = 158
const WAGER_H = 22
// Rough size of a seat label (with and without the shown hand above it) and where it may sit.
const ROOMY = { w: 122, h: 56, shown: 124, edge: 68, minTop: 64, minShownTop: 126, tableTop: 74 }
const COMPACT = { w: 76, h: 52, shown: 86, edge: 40, minTop: 56, minShownTop: 128, tableTop: 60 }

interface FirstPersonProps {
  view: ClientView
  wsStatus: WsStatus
  cue: Cue
  /** Everyone still drawn at the table, me included. */
  players: ClientPlayerView[]
  nameMap: Record<string, string>
  winnerIds: Set<string>
  hideActions: boolean
  seq: number
  actionResultVersion: number
  onAction: (action: ActionType, amount?: number) => boolean
  onExitAfterBust?: () => void
  onBack?: () => void
  onFail: () => void
}

/** Clockwise from me, the order the 3D table seats people in. */
function opponentsOf(players: ClientPlayerView[], myUserId: string) {
  const ordered = [...players].sort((a, b) => a.seatIndex - b.seatIndex)
  const me = ordered.findIndex((p) => p.userId === myUserId)
  if (me < 0) return ordered
  return [...ordered.slice(me + 1), ...ordered.slice(0, me)]
}

function toModel({ view, players, winnerIds }: FirstPersonProps): SceneModel {
  const me = players.find((p) => p.userId === view.myUserId)
  const awarded = view.roundAwards?.reduce((sum, a) => sum + a.amount, 0) ?? 0
  const revealed = new Set(view.revealedHands?.map((h) => h.userId) ?? [])
  return {
    handKey: `${view.sngId}:${view.handNumber}`,
    bigBlind: view.blindLevel.bigBlind,
    meId: view.myUserId,
    myStack: me?.stack ?? 0,
    myBet: me?.currentBet ?? 0,
    myTurn: view.actingUserId === view.myUserId,
    meAllin: me?.status === 'allin',
    meWon: winnerIds.has(view.myUserId),
    seats: opponentsOf(players, view.myUserId).map((p) => {
      const out = p.status === 'eliminated' && p.finishPlace !== 1
      return {
        id: p.userId,
        out,
        folded: p.status === 'folded',
        allin: p.status === 'allin',
        acting: view.actingUserId === p.userId,
        winner: winnerIds.has(p.userId),
        bet: p.currentBet,
        backs: !out && p.status !== 'folded' && !revealed.has(p.userId),
      }
    }),
    board: view.communityCards,
    best: view.revealedHands?.filter((h) => winnerIds.has(h.userId)).flatMap((h) => h.bestFive ?? []) ?? [],
    pot: awarded || view.potTotal - view.players.reduce((sum, p) => sum + p.currentBet, 0),
    awarded: awarded > 0,
  }
}

const ROLE = { btn: 'D', sb: 'SB', bb: 'BB' } as const

function badgeOf(player: ClientPlayerView, acting: boolean): { text: string; tone: string } | null {
  if (player.status === 'eliminated') return player.finishPlace === 1 ? null : { text: 'Busted', tone: 'dim' }
  if (player.status === 'folded') return { text: 'Folded', tone: 'dim' }
  if (player.status === 'allin') return { text: 'All in', tone: 'allin' }
  if (acting || !player.lastAction) return null
  const names = { fold: 'Folded', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', allin: 'All in' } as const
  const tones = { fold: 'dim', check: 'call', call: 'call', bet: 'raise', raise: 'raise', allin: 'allin' } as const
  return { text: names[player.lastAction.type], tone: tones[player.lastAction.type] }
}

interface Drag { pointer: number; startY: number; x: number; y: number; samples: { x: number; y: number; t: number }[]; push: Push | null }

export function FirstPerson(props: FirstPersonProps) {
  const { view, cue, players, nameMap, winnerIds, hideActions, seq, actionResultVersion } = props
  const root = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<ReturnType<typeof createTableScene> | null>(null)
  const still = useReducedMotion() ?? false
  const [ready, setReady] = useState(0)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [anchors, setAnchors] = useState<Anchors | null>(null)
  const [bonk, setBonk] = useState<{ id: number; userId: string; at: Screen } | null>(null)
  const [pushed, setPushed] = useState<(Push & { id: number }) | null>(null)
  const [dragging, setDragging] = useState<{ x: number; y: number; push: Push | null } | null>(null)
  const [peek, setPeek] = useState(false)
  const drag = useRef<Drag | null>(null)
  const pushes = useRef(0)
  const fail = useRef(props.onFail)
  fail.current = props.onFail

  const me = players.find((p) => p.userId === view.myUserId)
  const opponents = opponentsOf(players, view.myUserId)
  const myTurn = view.actingUserId === view.myUserId && props.wsStatus === 'connected' && me?.status === 'active' && !view.sittingOut && !hideActions
  const range = myTurn ? pushRange(view.legalActions) : null
  const hand = `${view.sngId}:${view.handNumber}`

  // ── Layout ───────────────────────────────────────────────────────────────
  const { width, height } = size
  const landscape = width >= 820 && width > height
  const compact = width < 520
  const seat = compact ? COMPACT : ROOMY
  const rail = height < 640 ? SHORT_RAIL : RAIL
  const cardW = landscape ? 88 : Math.round(Math.min(68, Math.max(46, width * 0.15)))
  const cardH = Math.round(cardW * 1.385)
  const cardsX = landscape ? (width - 372) / 2 : width * 0.44
  const cardsBottom = landscape ? 16 : rail - 2
  const stack = landscape
    ? { x: cardsX - cardW * 2.3, y: height - cardH * 0.75 }
    : { x: width * 0.81, y: height - rail - 46 }
  // My cards rest over the near rim, so the table gets the height.
  const tableBottom = landscape ? height - cardH - 28 : height - rail - cardH * 0.5

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // ── Scene ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    let bonkTimer: ReturnType<typeof setTimeout>
    let count = 0
    void import('./three/scene.js').then(({ createTableScene }) => {
      if (cancelled || !host.current) return
      scene.current = createTableScene(host.current, {
        still,
        onAnchors: setAnchors,
        onLost: () => fail.current(),
        onSound: (sound) => { pokerSound.play(sound === 'bonk' ? 'bonk' : sound === 'land' ? 'call' : 'blinds', 'table') },
        onBonk: (userId, at) => {
          setBonk({ id: ++count, userId, at })
          clearTimeout(bonkTimer)
          bonkTimer = setTimeout(() => setBonk(null), 900)
        },
      })
      setReady((n) => n + 1)
    }).catch(() => fail.current())
    return () => {
      cancelled = true
      clearTimeout(bonkTimer)
      scene.current?.dispose()
      scene.current = null
    }
  }, [still])

  useEffect(() => {
    if (!ready || !width || !height) return
    scene.current?.resize({ width, height, top: seat.tableTop, bottom: tableBottom, stack })
    // The numbers above all follow from the size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, width, height])

  // One cue plays once: a resize or a re-render must not replay it.
  const played = useRef(-1)
  useEffect(() => {
    if (!ready) return
    const fresh = played.current !== cue.id
    played.current = cue.id
    scene.current?.update(toModel(props), fresh ? cue : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, view, players, cue])

  // ── My push ──────────────────────────────────────────────────────────────
  const previewed = useRef(false)
  const onPreview = useCallback((preview: { action: ActionType; amount: number } | null) => {
    if (preview) scene.current?.stage(preview.amount)
    else if (previewed.current) scene.current?.stage(0)
    previewed.current = Boolean(preview)
  }, [])
  const onCommit = useCallback(() => { previewed.current = false; scene.current?.commit() }, [])
  useEffect(() => { scene.current?.release() }, [actionResultVersion])
  useEffect(() => { setPushed(null); setPeek(false) }, [view.actingUserId, hand])

  const local = (event: React.PointerEvent) => {
    const box = root.current!.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const down = (event: React.PointerEvent) => {
    void pokerSound.unlock()
    const point = local(event)
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointer: event.pointerId, startY: point.y, ...point, samples: [{ ...point, t: event.timeStamp }], push: null }
  }
  const move = (event: React.PointerEvent) => {
    const current = drag.current
    if (!current || current.pointer !== event.pointerId) return
    const point = local(event)
    current.x = point.x
    current.y = point.y
    current.samples = [...current.samples.slice(-12), { ...point, t: event.timeStamp }]
    if (!range) return
    const distance = current.startY - point.y
    if (distance < 18) {
      current.push = null
      setDragging(null)
      scene.current?.drag(null)
      return
    }
    const travel = Math.max(160, height * 0.4)
    const chips = amountFromDrag((distance - 18) / (travel - 18), range.low, range.high, view.blindLevel.smallBlind)
    current.push = snapPush(view.legalActions, chips)
    setDragging({ ...point, push: current.push })
    if (current.push) scene.current?.drag(point, current.push.amount)
  }
  const up = (event: React.PointerEvent) => {
    const current = drag.current
    if (!current || current.pointer !== event.pointerId) return
    drag.current = null
    setDragging(null)
    if (!current.push || !range) {
      scene.current?.drag(null)
      if (Math.abs(current.startY - current.y) < 18) scene.current?.fidget()
      return
    }
    const samples = [...current.samples, { ...local(event), t: event.timeStamp }]
    scene.current?.throwChips(current.push.amount, local(event), throwPower(samples))
    previewed.current = true
    setPushed({ ...current.push, id: ++pushes.current })
  }
  const abort = () => {
    drag.current = null
    setDragging(null)
    scene.current?.drag(null)
  }

  // ── Drawing ──────────────────────────────────────────────────────────────
  const clampX = (x: number) => Math.min(width - seat.edge, Math.max(seat.edge, x))
  const awarded = view.roundAwards?.reduce((sum, a) => sum + a.amount, 0) ?? 0
  const potTotal = awarded || view.potTotal
  const revealedOf = (userId: string) => view.revealedHands?.find((h) => h.userId === userId)
  const best = new Set(view.revealedHands?.filter((h) => winnerIds.has(h.userId)).flatMap((h) => h.bestFive ?? []) ?? [])
  const emphasis = (card: string) => ({
    highlighted: winnerIds.size > 0 && best.has(card),
    dim: winnerIds.size > 0 && best.size > 0 && !best.has(card),
    emphasisMs: cue.potLeave !== null ? cue.highlight : 0,
  })
  const floats = (userId: string) => cue.floats.filter((f) => f.userId === userId).map((f) => (
    <b key={f.id} className="t3-float" style={{ animationDelay: `${still ? 0 : f.delay}ms`, animationDuration: `${MS.float}ms` }}>
      +{f.amount.toLocaleString()}
    </b>
  ))

  // Bet labels never sit on the community cards or on the pot label above them.
  const wagerAt = (spot: Screen, amount: number) => {
    const { board } = anchors!
    const half = amount.toLocaleString().length * 4 + 8
    let x = spot.x
    let y = spot.y + 12
    const pot = { x: anchors!.pot.x, half: potTotal.toLocaleString().length * (compact ? 6 : 7.5) + 14, top: board.top - (compact ? 32 : 38) }
    if (x + half > board.left && x - half < board.right && y + WAGER_H > board.top && y < board.bottom) y = board.bottom + 6
    else if (potTotal > 0 && y < board.top && y + WAGER_H > pot.top && Math.abs(x - pot.x) < pot.half + half) {
      // A side bet steps out beside the pot; the one facing me goes above it.
      if (Math.abs(x - pot.x) < 8) y = pot.top - WAGER_H - 2
      else x = pot.x + Math.sign(x - pot.x) * (pot.half + half + 2)
    }
    return { left: x, top: y }
  }

  const mine = view.myHoleCards
  const folded = me?.status === 'folded'
  const scale = cardW / 52

  return (
    <div ref={root} className="t3" data-testid="table-3d" data-landscape={landscape} data-compact={compact}>
      <Ambient />
      <div ref={host} className="t3-canvas" />
      <p className="t3-sr">
        Board: {view.communityCards.join(' ') || 'empty'}. Your cards: {mine.join(' ') || 'none'}.
      </p>

      {anchors && opponents.map((player) => {
        const spot = anchors.seats[player.userId]
        if (!spot) return null
        const acting = view.actingUserId === player.userId
        const shown = revealedOf(player.userId)
        const winner = winnerIds.has(player.userId)
        // Phones show the hand's kind only; its ranks are on the cards.
        const badge = shown ? { text: compact ? shown.handName.split(',')[0]! : shown.handName, tone: winner ? 'allin' : 'dim' } : badgeOf(player, acting)
        const name = nameMap[player.userId] ?? player.userId.slice(0, 8)
        // Far seats show their hand under the chin, so the cat's face stays in view.
        // A wide hand name needs more room from the screen edge.
        // So does the wider plate of whoever is to act.
        const edge = shown && !compact ? 78 : acting && compact ? seat.edge + 6 : seat.edge
        const x = Math.min(width - edge, Math.max(edge, spot.x))
        const chin = !compact && Boolean(shown) && spot.y < 170
        // On phones a side seat hangs a little lower, more with its hand shown, clear of the seat behind it.
        const low = compact && (spot.x < 76 || spot.x > width - 76) ? (shown ? (opponents.length > 3 ? 64 : 28) : 10) : 0
        const top = chin ? anchors.chins[player.userId]!.y : Math.max(shown ? seat.minShownTop : seat.minTop, spot.y + low)
        // A side seat that would land on the community cards sits just under them instead.
        const height = shown ? seat.shown : seat.h
        const [from, to] = chin ? [top, top + height] : [top - height, top]
        const { board } = anchors
        // A hand name can be wider than the plate.
        const half = (shown ? seat.w + 8 : seat.w) / 2
        const covers = x + half > board.left && x - half < board.right && to > board.top && from < board.bottom
        const below = chin || covers
        return (
          <div
            key={player.userId}
            data-testid="seat"
            className="t3-seat"
            data-acting={acting}
            data-winner={winner}
            data-dim={player.status === 'folded' || player.status === 'eliminated'}
            data-below={below}
            style={{ left: x, top: covers ? board.bottom + 8 : top }}
          >
            {shown && (
              <div className="t3-shown">
                {shown.cards.map((card, i) => (
                  <FlippingCard
                    key={`${hand}-${i}`}
                    card={card}
                    size="sm"
                    {...(cue.reveal[player.userId] !== undefined ? { appearMs: Math.max(0, cue.reveal[player.userId]! - 120), flipMs: cue.reveal[player.userId] } : {})}
                    {...emphasis(card)}
                  />
                ))}
              </div>
            )}
            <div className="t3-plate">
              {acting && <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={26} showSeconds={false} />}
              <span className="t3-name">{name}</span>
              <span className="t3-stack" data-testid="seat-stack"><AnimatedNumber value={player.stack} delayMs={cue.stack[player.userId] ?? 0} /></span>
              {player.role && <i className="t3-role" data-role={player.role}>{ROLE[player.role]}</i>}
            </div>
            {badge && <span className="t3-badge" data-tone={badge.tone} data-hand={shown ? true : undefined}>{badge.text}</span>}
            {floats(player.userId)}
          </div>
        )
      })}

      {anchors && potTotal > 0 && !(awarded && cue.potLeave === null) && (
        <div className="t3-pot" data-testid="pot" data-leaving={cue.potLeave !== null} style={{ left: anchors.pot.x, top: anchors.board.top - 4, transitionDelay: `${cue.potLeave ?? 0}ms` }}>
          <AnimatedNumber value={potTotal} delayMs={still ? 0 : cue.potCount} />
        </div>
      )}

      {anchors && players.filter((p) => p.currentBet > 0).map((p) => {
        const spot = anchors.bets[p.userId]
        return spot && (
          <span key={`${p.userId}-${view.street}-${p.currentBet}`} className="t3-wager" style={{ ...wagerAt(spot, p.currentBet), animationDelay: `${still ? 0 : cue.bet[p.userId] ?? 0}ms` }}>
            {p.currentBet.toLocaleString()}
          </span>
        )
      })}

      {bonk && <span key={bonk.id} className="t3-bonk" style={{ left: clampX(bonk.at.x), top: Math.max(60, bonk.at.y) }}>BONK!</span>}

      {me && anchors && (
        <div className="t3-my-chips" style={{ left: stack.x, top: stack.y }}>
          <div
            className="t3-push"
            data-testid="chip-push"
            data-armed={Boolean(range)}
            aria-label="Push chips"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={abort}
          />
          <span className="t3-mine" data-acting={view.actingUserId === view.myUserId}>
            {view.actingUserId === view.myUserId && <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={24} showSeconds={false} />}
            <span data-testid="seat-stack"><AnimatedNumber value={me.stack} delayMs={cue.stack[me.userId] ?? 0} /></span>
            {me.role && <i className="t3-role" data-role={me.role}>{ROLE[me.role]}</i>}
          </span>
          {floats(me.userId)}
        </div>
      )}

      {dragging?.push && (
        <div className="t3-amount" data-testid="push-amount" style={{ left: clampX(dragging.x), top: Math.max(70, dragging.y - 74) }}>
          {dragging.push.action === 'allin' || dragging.push.amount === me?.stack ? 'All in' : dragging.push.action === 'raise' ? 'Raise' : dragging.push.action === 'bet' ? 'Bet' : 'Call'}
          <b>{dragging.push.amount.toLocaleString()}</b>
        </div>
      )}

      {me && mine.length > 0 && (
        <button
          type="button"
          className="t3-hole"
          data-testid="hole-cards"
          data-peek={peek}
          data-folded={folded}
          aria-pressed={peek}
          aria-label={folded ? 'View folded cards' : 'Peek at your cards'}
          style={{ left: cardsX, bottom: cardsBottom, width: cardW * 2 + 8, height: cardH }}
          onClick={() => { setPeek((on) => !on); void pokerSound.unlock(); pokerSound.play('reveal', 'table') }}
        >
          {mine.map((card, i) => (
            <span key={`${hand}-${i}`} style={{ width: cardW, height: cardH }}>
              <span style={{ transform: `scale(${scale})` }}>
                {folded ? <CardFaceOrBack card={card} up={peek} /> : (
                  <FlippingCard
                    card={card}
                    size="md"
                    {...(cue.holeCards[me.userId] ? { appearMs: cue.holeCards[me.userId]![i], flipMs: cue.myCardsFlip, from: { x: (anchors?.deck.x ?? cardsX) / scale - cardsX / scale, y: -height * 0.45 / scale } } : {})}
                    {...emphasis(card)}
                  />
                )}
              </span>
            </span>
          ))}
        </button>
      )}

      <div className="t3-rail">
        {!hideActions && (
          <ActionBar
            view={view}
            wsStatus={props.wsStatus}
            onAction={props.onAction}
            onExitAfterBust={props.onExitAfterBust}
            onBack={props.onBack}
            seq={seq}
            actionResultVersion={actionResultVersion}
            pushed={pushed}
            onPreview={onPreview}
            onCommit={onCommit}
          />
        )}
      </div>
    </div>
  )
}

/** A folded hand lies face down until you lift it. */
function CardFaceOrBack({ card, up }: { card: string; up: boolean }) {
  return up ? <CardFace card={card} size="md" /> : <FlippingCard card={null} size="md" />
}
