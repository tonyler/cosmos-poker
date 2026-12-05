import { useMemo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MotionConfig, useReducedMotion } from 'framer-motion'
import type { ActionType, ClientPlayerView, ClientView, WsStatus } from '../../types.js'
import { Seat, type SeatCue } from './Seat.js'
import { CommunityCards } from './CommunityCards.js'
import { ActionBar } from './ActionBar.js'
import { BlindIndicator } from './BlindIndicator.js'
import { SoundSettings } from './SoundSettings.js'
import { GameLog } from './GameLog.js'
import { VoteEndModal } from './VoteEndModal.js'
import { BetSpots, Flights, Pot } from './MotionLayer.js'
import { buildCue, emptyCue } from './director.js'
import { boardYPercent, makeGeometry, seatPercents } from './geometry.js'
import { useStore } from '../../store/index.js'
import { T } from '../../lib/tokens.js'
import { MS } from '../../lib/motion.js'

const ACTION_BAR_H = 72

interface TableProps {
  view: ClientView
  wsStatus: WsStatus
  nameMap: Record<string, string>
  photoMap: Record<string, string | null>
  onAction: (action: ActionType, amount?: number) => boolean
  onExitAfterBust?: () => void
  onBack?: () => void
  onSoundPreferenceChange: () => void
  onSendWs?: (msg: Record<string, unknown>) => void
}

/** Felt size in px, so seats, bets and the pot share one coordinate space. */
function useSize<E extends HTMLElement>() {
  const ref = useRef<E>(null)
  const [size, setSize] = useState({ width: 375, height: 595 })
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

function isBusted(player: ClientPlayerView): boolean {
  return player.status === 'eliminated' && player.finishPlace !== 1
}

/** The director's cue and any seats to keep until its pot award lands. */
function useFrame(view: ClientView) {
  const prev = useRef<ClientView | null>(null)
  const id = useRef(0)
  const frame = useMemo(() => {
    const previous = prev.current
    const cue = previous === view ? emptyCue(id.current) : buildCue(previous, view, ++id.current)
    const busted = cue.potLeave === null ? [] : view.players.filter((player) =>
      isBusted(player) && previous?.players.some((before) => before.userId === player.userId && !isBusted(before)),
    ).map((player) => player.userId)
    return { cue, busted }
  }, [view])
  useEffect(() => { prev.current = view }, [view])
  return frame
}

export function Table({ view, wsStatus, nameMap, photoMap, onAction, onExitAfterBust, onBack, onSoundPreferenceChange, onSendWs }: TableProps) {
  const lastSeq = useStore((s) => s.lastSeq)
  const actionResultVersion = useStore((s) => s.actionResultVersion)
  const showdownActive = useStore((s) => s.showdownActive)
  const clearHandAwardsForHand = useStore((s) => s.clearHandAwardsForHand)
  const handAwardsHandNumber = useStore((s) => s.handAwardsHandNumber)
  const gameLog = useStore((s) => s.gameLog)
  const voteEnd = useStore((s) => s.voteEnd)
  const [logOpen, setLogOpen] = useState(false)
  const myPlayer = view.players.find(p => p.userId === view.myUserId)

  const [feltRef, size] = useSize<HTMLDivElement>()
  const { cue, busted } = useFrame(view)
  const reduceMotion = useReducedMotion()
  const handKey = `${view.sngId}:${view.handNumber}`
  const [bustHold, setBustHold] = useState<{ handKey: string; userIds: string[]; delay: number } | null>(null)
  useLayoutEffect(() => {
    if (!reduceMotion && busted.length) setBustHold({ handKey, userIds: busted, delay: cue.end })
  }, [busted, reduceMotion, handKey, cue.end])
  useEffect(() => {
    if (!bustHold) return
    const id = setTimeout(() => setBustHold(null), bustHold.delay)
    return () => clearTimeout(id)
  }, [bustHold])
  const heldBusts = !reduceMotion && bustHold?.handKey === handKey ? bustHold.userIds : []

  // Layout only includes active players (+ those held briefly for the bust animation).
  // This makes 3→2 reposition to the 2-player opposite layout once the bust clears.
  const visiblePlayers = useMemo(
    () => view.players.filter(p => !isBusted(p) || heldBusts.includes(p.userId)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.players, heldBusts],
  )
  const seats = useMemo(() => seatPercents(visiblePlayers, view.myUserId), [visiblePlayers, view.myUserId])
  const geo = useMemo(() => makeGeometry(size.width, size.height, seats, visiblePlayers.length, view.myUserId), [size, seats, visiblePlayers.length, view.myUserId])

  const awards = view.roundAwards ?? []
  const winnerIds = useMemo(() => new Set(awards.map((a) => a.userId)), [awards])

  // Hold the result until the director's sequence has played.
  const [settleAt, setSettleAt] = useState<number | null>(null)
  useEffect(() => { if (cue.potLeave !== null) setSettleAt(Date.now() + cue.end + 500) }, [cue])
  useEffect(() => {
    if (!showdownActive || handAwardsHandNumber === null) return
    const hand = handAwardsHandNumber
    const until = Math.max(view.transitionEndsAt ?? 0, settleAt ?? Date.now() + 2_500)
    const id = setTimeout(() => clearHandAwardsForHand(hand), Math.max(0, until - Date.now()))
    return () => clearTimeout(id)
  }, [showdownActive, handAwardsHandNumber, view.transitionEndsAt, settleAt, clearHandAwardsForHand])

  // Don't offer actions on cards I haven't seen yet: hold the bar while mine are dealt.
  const [dealing, setDealing] = useState(false)
  useEffect(() => {
    if (reduceMotion || !cue.newHand || !cue.myCardsFlip) {
      setDealing(false)
      return
    }
    setDealing(true)
    const id = setTimeout(() => setDealing(false), cue.myCardsFlip + MS.flip / 2)
    return () => clearTimeout(id)
  }, [cue, reduceMotion])

  const seatCue = (userId: string): SeatCue => ({
    dealt: cue.holeCards[userId],
    flip: userId === view.myUserId && cue.newHand ? cue.myCardsFlip : undefined,
    reveal: cue.reveal[userId],
    stack: cue.stack[userId],
    emphasis: cue.potLeave !== null ? cue.highlight : undefined,
  })

  return (
    <MotionConfig reducedMotion="user">
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: `radial-gradient(ellipse at 50% 0%, rgba(22, 97, 77, 0.24) 0%, ${T.base} 52%, ${T.roomVoid} 100%)`,
        overflow: 'hidden',
      }}>
        {/* Top safe-area spacer so 6-max top seat never collides with phone notch */}
        <div style={{ height: 'env(safe-area-inset-top)', flexShrink: 0 }} />

        <div ref={feltRef} style={{ flex: 1, position: 'relative' }}>
          {/* 2.5D Sculpted Midnight Felt Poker Table (shallow 7deg perspective) */}
          <div
            aria-hidden
            style={{
              position: 'absolute',
              inset: '14px 14px 16px',
              perspective: 900,
              pointerEvents: 'none',
              zIndex: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {/* Outer padded rail */}
            <div style={{
              width: '100%',
              height: '100%',
              borderRadius: '148px / 170px',
              background: T.railOuter,
              padding: 12,
              boxShadow: T.shadowTable,
              border: `1px solid ${T.railHighlight}`,
              transform: 'rotateX(7deg)',
              transformOrigin: '50% 58%',
            }}>
              {/* Recessed emerald velvet felt with warm overhead lamp vignette */}
              <div style={{
                width: '100%',
                height: '100%',
                borderRadius: '136px / 158px',
                position: 'relative',
                overflow: 'hidden',
                background: [
                  'radial-gradient(ellipse 68% 42% at 50% 24%, rgba(252, 211, 77, 0.11) 0%, transparent 65%)',
                  `radial-gradient(ellipse 80% 72% at 50% 42%, ${T.feltLight} 0%, ${T.feltMid} 52%, ${T.feltEdge} 92%)`,
                ].join(', '),
                boxShadow: T.shadowFelt,
              }}>
                {/* Subtle woven felt grain */}
                <div style={{
                  position: 'absolute',
                  inset: 0,
                  opacity: 0.14,
                  backgroundImage: 'radial-gradient(rgba(255,255,255,0.22) 0.5px, transparent 0.5px)',
                  backgroundSize: '4px 4px',
                }} />
                {/* Etched brass betting line */}
                <div style={{
                  position: 'absolute',
                  inset: '20px 18px',
                  borderRadius: '116px / 138px',
                  border: `1px solid ${T.feltLine}`,
                }} />
              </div>
            </div>
          </div>

          {/* Quiet top-left 44x44 Game Log trigger opposite BlindIndicator */}
          <button
            data-testid="log-button"
            aria-label="Game log"
            onClick={() => setLogOpen(o => !o)}
            className="tactile-btn"
            style={{
              position: 'absolute',
              top: 10,
              left: 10,
              zIndex: 20,
              width: 44,
              height: 44,
              borderRadius: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: logOpen ? T.bgPurple : T.glass,
              border: `1px solid ${logOpen ? T.borderStrong : T.border}`,
              boxShadow: T.shadowPill,
              cursor: 'pointer',
              color: logOpen ? T.textPurple : T.textSecondary,
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
              <path d="M3 4.5h12M3 9h9M3 13.5h11" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
          </button>

          {/* End Game vote button — only when player is active and game is running */}
          {myPlayer && myPlayer.status !== 'eliminated' && view.status === 'running' && onSendWs && (
            <button
              data-testid="end-game-button"
              aria-label="End game"
              onClick={() => onSendWs({ type: 'vote_end_propose', tableId: view.sngId })}
              disabled={!!voteEnd || view.actingUserId !== null}
              className="tactile-btn"
              style={{
                position: 'absolute',
                top: 10,
                left: 62,
                zIndex: 20,
                width: 44,
                height: 44,
                borderRadius: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: T.glass,
                border: `1px solid ${T.border}`,
                boxShadow: T.shadowPill,
                cursor: (voteEnd || view.actingUserId !== null) ? 'not-allowed' : 'pointer',
                color: T.textSecondary,
                opacity: (voteEnd || view.actingUserId !== null) ? 0.4 : 1,
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {/* Door/exit icon */}
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
                <path d="M7 2H4a1 1 0 00-1 1v12a1 1 0 001 1h3M12 13l4-4-4-4M7 9h9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}

          <SoundSettings onChange={onSoundPreferenceChange} />

          {/* Top-right Blind & level timer */}
          <div style={{ position: 'absolute', top: 10, right: 10, zIndex: 20 }}>
            <BlindIndicator blindLevel={view.blindLevel} levelEndsAt={view.levelEndsAt} />
          </div>

          {/* Community cards */}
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
            if (isBusted(player) && !heldBusts.includes(player.userId)) return null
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

          {logOpen && <GameLog entries={gameLog} onClose={() => setLogOpen(false)} />}

          {voteEnd && onSendWs && (
            <VoteEndModal
              vote={voteEnd}
              myUserId={view.myUserId}
              nameMap={nameMap}
              onRespond={(accept) => onSendWs({ type: 'vote_end_respond', tableId: view.sngId, accept })}
            />
          )}
        </div>

        {/* Fixed bottom glass rail with safe-area padding so the table never jumps between turns */}
        <div style={{
          flexShrink: 0,
          minHeight: ACTION_BAR_H,
          paddingBottom: 'env(safe-area-inset-bottom)',
          position: 'relative',
          zIndex: 50,
          background: T.glass,
          borderTop: `1px solid ${T.borderRow}`,
        }}>
          {dealing
            ? null
            : <ActionBar view={view} wsStatus={wsStatus} onAction={onAction} onExitAfterBust={onExitAfterBust} onBack={onBack} seq={lastSeq} actionResultVersion={actionResultVersion} />}
        </div>
      </div>
    </MotionConfig>
  )
}
