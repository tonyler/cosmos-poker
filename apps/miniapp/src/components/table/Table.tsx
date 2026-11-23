import { useMemo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MotionConfig } from 'framer-motion'
import type { ActionType, ClientView, WsStatus } from '../../types.js'
import { Seat, type SeatCue } from './Seat.js'
import { CommunityCards } from './CommunityCards.js'
import { ActionBar } from './ActionBar.js'
import { BlindIndicator } from './BlindIndicator.js'
import { GameLog } from './GameLog.js'
import { BetSpots, Flights, Pot } from './MotionLayer.js'
import { buildCue, emptyCue, type Cue } from './director.js'
import { boardYPercent, makeGeometry, seatPercents } from './geometry.js'
import { useStore } from '../../store/index.js'
import { haptic } from '../../lib/haptics.js'
import { T } from '../../lib/tokens.js'
import { MS } from '../../lib/motion.js'

const ACTION_BAR_H = 69

interface TableProps {
  view: ClientView
  wsStatus: WsStatus
  nameMap: Record<string, string>
  photoMap: Record<string, string | null>
  onAction: (action: ActionType, amount?: number) => boolean
  onExitAfterBust?: () => void
  onBack?: () => void
}

/** Felt size in px, so seats, bets and the pot share one coordinate space. */
function useSize<E extends HTMLElement>() {
  const ref = useRef<E>(null)
  const [size, setSize] = useState({ width: 390, height: 640 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

/** The director's cue for each new frame, computed once per frame. */
function useCue(view: ClientView): Cue {
  const prev = useRef<ClientView | null>(null)
  const id = useRef(0)
  const cue = useMemo(() => (prev.current === view ? emptyCue(id.current) : buildCue(prev.current, view, ++id.current)), [view])
  useEffect(() => { prev.current = view }, [view])
  return cue
}

export function Table({ view, wsStatus, nameMap, photoMap, onAction, onExitAfterBust, onBack }: TableProps) {
  const lastSeq = useStore((s) => s.lastSeq)
  const actionResultVersion = useStore((s) => s.actionResultVersion)
  const showdownActive = useStore((s) => s.showdownActive)
  const clearHandAwardsForHand = useStore((s) => s.clearHandAwardsForHand)
  const handAwardsHandNumber = useStore((s) => s.handAwardsHandNumber)
  const gameLog = useStore((s) => s.gameLog)
  const [logOpen, setLogOpen] = useState(false)

  const [feltRef, size] = useSize<HTMLDivElement>()
  const seats = useMemo(() => seatPercents(view.players, view.myUserId), [view.players, view.myUserId])
  const geo = useMemo(() => makeGeometry(size.width, size.height, seats, view.players.length, view.myUserId), [size, seats, view.players.length, view.myUserId])
  const cue = useCue(view)

  const awards = view.roundAwards ?? []
  const winnerIds = useMemo(() => new Set(awards.map((a) => a.userId)), [awards])

  // Hold the result until the director's sequence has played (the server's
  // pause bounds it; the last hand of a game has no pause, so use the cue).
  const [settleAt, setSettleAt] = useState<number | null>(null)
  useEffect(() => { if (cue.potLeave !== null) setSettleAt(Date.now() + cue.end + 500) }, [cue])
  useEffect(() => {
    if (!showdownActive || handAwardsHandNumber === null) return
    const hand = handAwardsHandNumber
    const until = Math.max(view.transitionEndsAt ?? 0, settleAt ?? Date.now() + 2_500)
    const id = setTimeout(() => clearHandAwardsForHand(hand), Math.max(0, until - Date.now()))
    return () => clearTimeout(id)
  }, [showdownActive, handAwardsHandNumber, view.transitionEndsAt, settleAt, clearHandAwardsForHand])

  // Haptics: a tap when it becomes my turn, a buzz of success when I win a pot.
  const wasMyTurn = useRef(false)
  useEffect(() => {
    const mine = view.actingUserId === view.myUserId
    if (mine && !wasMyTurn.current) haptic.impact('medium')
    wasMyTurn.current = mine
  }, [view.actingUserId, view.myUserId])
  useEffect(() => {
    const myFloat = cue.floats.find((f) => f.userId === view.myUserId)
    if (!myFloat) return
    const id = setTimeout(() => haptic.notify('success'), myFloat.delay)
    return () => clearTimeout(id)
  }, [cue, view.myUserId])

  // Don't offer actions on cards I haven't seen yet: hold the bar while mine are dealt.
  const [dealing, setDealing] = useState(false)
  useEffect(() => {
    if (!cue.newHand || !cue.myCardsFlip) return
    setDealing(true)
    const id = setTimeout(() => setDealing(false), cue.myCardsFlip + MS.flip / 2)
    return () => clearTimeout(id)
  }, [cue])

  const seatCue = (userId: string): SeatCue => ({
    dealt: cue.holeCards[userId],
    flip: userId === view.myUserId && cue.newHand ? cue.myCardsFlip : undefined,
    reveal: cue.reveal[userId],
    stack: cue.stack[userId],
    emphasis: cue.potLeave !== null ? cue.highlight : undefined,
  })

  return (
    <MotionConfig reducedMotion="user">
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: T.base, overflow: 'hidden' }}>
        <div ref={feltRef} style={{ flex: 1, position: 'relative', background: T.felt }}>
          <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 10 }}>
            <BlindIndicator blindLevel={view.blindLevel} levelEndsAt={view.levelEndsAt} />
          </div>

          <div style={{ position: 'absolute', top: `${boardYPercent(view.players.length)}%`, left: '50%', transform: 'translate(-50%, -50%) translateZ(0)', zIndex: 5 }}>
            <CommunityCards
              cards={view.communityCards}
              handNumber={view.handNumber}
              revealedHands={view.revealedHands}
              winnerIds={winnerIds}
              dealAt={cue.board}
              emphasisMs={cue.potLeave !== null ? cue.highlight : 0}
            />
          </div>

          <Pot view={view} cue={cue} geo={geo} />
          <BetSpots view={view} cue={cue} geo={geo} />

          {view.players.map((player) => {
            const pos = seats.get(player.userId)
            if (!pos) return null
            const isMe = player.userId === view.myUserId
            const s = geo.seat(player.userId)
            return (
              <div
                key={player.userId}
                style={{ position: 'absolute', left: `${pos.x}%`, top: `${pos.y}%`, transform: 'translate(-50%, -50%) translateZ(0)', zIndex: isMe ? 8 : 6 }}
              >
                <Seat
                  player={player}
                  isMe={isMe}
                  view={view}
                  nameMap={nameMap}
                  photoUrl={photoMap[player.userId] ?? null}
                  revealedHand={view.revealedHands?.find((h) => h.userId === player.userId)}
                  isWinner={winnerIds.has(player.userId)}
                  settled={winnerIds.size > 0}
                  cue={seatCue(player.userId)}
                  muck={{ x: geo.board.x - s.x, y: geo.board.y - s.y }}
                  handAt={geo.shownHand(player.userId)}
                />
              </div>
            )
          })}

          <Flights cue={cue} geo={geo} myUserId={view.myUserId} />

          <button
            aria-label="Hand log"
            title="Hand log"
            onClick={() => setLogOpen(o => !o)}
            style={{
              position: 'absolute', bottom: 12, right: 12, zIndex: 20, width: 40, height: 40, padding: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 20, cursor: 'pointer',
              background: logOpen ? T.bgPurple : T.pillBg, border: `1px solid ${logOpen ? T.borderStrong : T.border}`,
              color: logOpen ? T.textPurple : T.textMuted,
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M3 4h10M3 8h10M3 12h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>

          {logOpen && <GameLog entries={gameLog} onClose={() => setLogOpen(false)} />}
        </div>

        {/* One fixed height for every bar state, so the felt (and every seat) never moves. */}
        <div style={{ flexShrink: 0, height: ACTION_BAR_H, position: 'relative', zIndex: 50 }}>
          {dealing
            ? null
            : <ActionBar view={view} wsStatus={wsStatus} onAction={onAction} onExitAfterBust={onExitAfterBust} onBack={onBack} seq={lastSeq} actionResultVersion={actionResultVersion} />}
        </div>
      </div>
    </MotionConfig>
  )
}
