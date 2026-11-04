import { useMemo, useEffect, useState } from 'react'
import type { ActionType, ClientView, ClientPlayerView, WsStatus } from '../../types.js'
import { Seat } from './Seat.js'
import { CommunityCards } from './CommunityCards.js'
import { ActionBar } from './ActionBar.js'
import { BlindIndicator } from './BlindIndicator.js'
import { TimerRing } from './TimerRing.js'
import { GameLog } from './GameLog.js'
import { ShowdownPopup } from './ShowdownPopup.js'
import { useStore } from '../../store/index.js'
import { T } from '../../lib/tokens.js'


interface TableProps {
  view: ClientView
  wsStatus: WsStatus
  nameMap: Record<string, string>
  photoMap: Record<string, string | null>
  onAction: (action: ActionType, amount?: number) => boolean
  onExitAfterBust?: () => void
  onBack?: () => void
}

interface SeatPosition {
  x: number  // percentage
  y: number  // percentage
}

// Hardcoded positions per player count: index 0 = me (bottom), clockwise.
// Community cards sit at ~46% (5-6p) or 53% (2-4p) — side seats must stay clear.
const SEAT_POS: Record<number, Array<{ x: number; y: number }>> = {
  2: [{ x: 50, y: 78 }, { x: 50, y: 14 }],
  3: [{ x: 50, y: 78 }, { x: 80, y: 22 }, { x: 20, y: 22 }],
  4: [{ x: 50, y: 78 }, { x: 82, y: 30 }, { x: 50, y: 14 }, { x: 18, y: 30 }],
  // 5p: side seats pushed to y=67 (below cards at ~46%), x aligned with top seats
  5: [{ x: 50, y: 78 }, { x: 82, y: 67 }, { x: 72, y: 12 }, { x: 28, y: 12 }, { x: 18, y: 67 }],
  // 6p: lower-side seats at y=68, x aligned with upper-side seats
  6: [{ x: 50, y: 78 }, { x: 82, y: 68 }, { x: 80, y: 18 }, { x: 50, y: 8 }, { x: 20, y: 18 }, { x: 18, y: 68 }],
}

function computeSeatPositions(
  players: ClientPlayerView[],
  myUserId: string,
): Map<string, SeatPosition> {
  const myIdx = players.findIndex((p) => p.userId === myUserId)
  const n = players.length
  const positions = SEAT_POS[n]
  const result = new Map<string, SeatPosition>()

  players.forEach((p, i) => {
    const relIdx = ((i - myIdx) + n) % n
    if (positions) {
      result.set(p.userId, positions[relIdx]!)
    } else {
      // Fallback ellipse for uncommon counts
      const angleDeg = 90 - relIdx * (360 / n)
      const angleRad = (angleDeg * Math.PI) / 180
      result.set(p.userId, { x: 50 + 38 * Math.cos(angleRad), y: 45 + 30 * Math.sin(angleRad) })
    }
  })

  return result
}

export function Table({ view, wsStatus, nameMap, photoMap, onAction, onExitAfterBust, onBack }: TableProps) {
  const lastSeq = useStore((s) => s.lastSeq)
  const actionResultVersion = useStore((s) => s.actionResultVersion)
  const handAwards = useStore((s) => s.handAwards)
  const showdownActive = useStore((s) => s.showdownActive)
  const clearHandAwardsForHand = useStore((s) => s.clearHandAwardsForHand)
  const handAwardsHandNumber = useStore((s) => s.handAwardsHandNumber)
  const gameLog = useStore((s) => s.gameLog)
  const [logOpen, setLogOpen] = useState(false)
  const [dismissedResultHand, setDismissedResultHand] = useState<number | null>(null)

  const seatPositions = useMemo(
    () => computeSeatPositions(view.players, view.myUserId),
    [view.players, view.myUserId],
  )

  const potTotal = view.potTotal

  // Clear winner highlight after the server-controlled transition.
  useEffect(() => {
    if (!showdownActive || handAwards.length === 0 || handAwardsHandNumber === null) return
    // Snapshot the hand number this timer belongs to. If hand N+1 also ends in
    // 1 winner before this fires, handAwards.length stays 1 so the effect won't
    // re-run — but we must not wipe hand N+1's awards with hand N's timer.
    const timerHand = handAwardsHandNumber
    // The final hand has no next-hand transition, so use the same short
    // display period as the popup. For live hands, always follow the latest
    // server deadline (the award event arrives just before its state frame).
    const delay = Math.max(0, (view.transitionEndsAt ?? (Date.now() + 2_500)) - Date.now())
    const id = setTimeout(() => {
      // Only clear if no newer hand has taken over the awards slot
      clearHandAwardsForHand(timerHand)
    }, delay)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showdownActive, handAwards.length, handAwardsHandNumber, view.transitionEndsAt, view.handNumber, clearHandAwardsForHand])

  const serverAwards = view.roundAwards ?? []
  const resultAwards = handAwards.length > 0 ? handAwards : serverAwards
  const resultHandNumber = handAwards.length > 0 ? handAwardsHandNumber : view.handNumber
  const resultActive = resultAwards.length > 0 && resultHandNumber === view.handNumber && dismissedResultHand !== resultHandNumber

  useEffect(() => {
    if (dismissedResultHand !== null && dismissedResultHand !== view.handNumber) setDismissedResultHand(null)
  }, [dismissedResultHand, view.handNumber])

  const dismissResult = (handNumber: number) => {
    setDismissedResultHand(handNumber)
    clearHandAwardsForHand(handNumber)
  }

  const winnerIds = useMemo(
    () => new Set(resultAwards.map((a) => a.userId)),
    [resultAwards],
  )

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: '#0d0b1e',
        overflow: 'hidden',
      }}
    >
      {/* Reconnecting state handled by spinner in TableScreen */}

      {/* Felt area */}
      <div
        style={{
          flex: 1,
          position: 'relative',
          background: 'radial-gradient(ellipse at 50% 45%, #1a1060 0%, #0d0b1e 70%)',
        }}
      >
        {/* Hand number top-left */}
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 12,
            fontFamily: 'Syne, sans-serif',
            fontSize: 10,
            fontWeight: 600,
            color: '#4b5563',
            zIndex: 10,
          }}
        >
          Hand #{view.handNumber}
        </div>

        {/* Blind indicator top-right */}
        <div
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            zIndex: 10,
          }}
        >
          <BlindIndicator blindLevel={view.blindLevel} levelEndsAt={view.levelEndsAt} />
        </div>

        {/* Community cards: shift up for 5-6p so side seats (y≈67-68%) don't overlap */}
        <div
          style={{
            position: 'absolute',
            top: view.players.length >= 5 ? '46%' : '53%',
            left: '50%',
            transform: 'translate(-50%, -50%) translateZ(0)',
            zIndex: 5,
          }}
        >
          <CommunityCards
            cards={view.communityCards}
            street={view.street}
            revealedHands={view.revealedHands}
            myUserId={view.myUserId}
            potTotal={potTotal}
            winnerIds={winnerIds}
          />
        </div>

        {/* Fixed turn timer — bottom-left of felt */}
        {view.actingUserId && (
          <div style={{
            position: 'absolute',
            bottom: 12,
            left: 12,
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            background: 'rgba(13,11,30,0.92)',
            border: '1px solid rgba(167,139,250,0.25)',
            borderRadius: 20,
            padding: '5px 10px 5px 5px',
          }}>
            <TimerRing deadline={view.actingDeadline} timeoutMs={view.turnTimeoutMs} size={32} />
            <span style={{
              fontFamily: 'Syne, sans-serif',
              fontSize: 11,
              fontWeight: 700,
              color: view.actingUserId === view.myUserId ? '#a78bfa' : '#9ca3af',
            }}>
              {view.actingUserId === view.myUserId
                ? 'Your turn'
                : `${nameMap[view.actingUserId] ?? '…'}'s turn`}
            </span>
          </div>
        )}

        {/* Seats */}
        {view.players.map((player) => {
          const pos = seatPositions.get(player.userId)
          if (!pos) return null
          const isMe = player.userId === view.myUserId

          return (
            <div
              key={player.userId}
              style={{
                position: 'absolute',
                left: `${pos.x}%`,
                top: `${pos.y}%`,
                transform: 'translate(-50%, -50%) translateZ(0)',
                zIndex: isMe ? 8 : 6,
              }}
            >
              <Seat
                player={player}
                isMe={isMe}
                view={view}
                nameMap={nameMap}
                photoUrl={photoMap[player.userId] ?? null}
                // The result overlay owns card comparison at showdown; keeping
                // cards out of seats there prevents the table layout colliding.
                revealedHand={showdownActive ? undefined : view.revealedHands?.find(h => h.userId === player.userId)}
                isWinner={winnerIds.has(player.userId)}
              />
            </div>
          )
        })}

        {/* Log toggle — bottom-right pill, mirrors the timer pill on bottom-left */}
        <button
          onClick={() => setLogOpen(o => !o)}
          style={{
            position: 'absolute',
            bottom: 12,
            right: 12,
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            background: logOpen ? 'rgba(124,58,237,0.4)' : 'rgba(13,11,30,0.92)',
            border: `1px solid ${logOpen ? T.borderStrong : 'rgba(167,139,250,0.25)'}`,
            borderRadius: 20,
            padding: '5px 10px',
            cursor: 'pointer',
            color: logOpen ? T.textPurple : T.textMuted,
            fontFamily: T.syne,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: '0.02em',
          }}
        >
          ≡ LOG
        </button>

        {/* Game log panel */}
        {logOpen && <GameLog entries={gameLog} onClose={() => setLogOpen(false)} />}

        {/* Showdown popup — only render when awards belong to the current hand */}
        {resultActive && resultHandNumber !== null && (
          <ShowdownPopup
            key={resultHandNumber}
            view={view}
            awards={resultAwards}
            nameMap={nameMap}
            seatPositions={seatPositions}
            handNumber={resultHandNumber}
            onDismiss={dismissResult}
          />
        )}
      </div>

      {/* Action bar at bottom */}
      <div style={{ flexShrink: 0 }}>
        <ActionBar
          view={view}
          wsStatus={wsStatus}
          onAction={onAction}
          onExitAfterBust={onExitAfterBust}
          onBack={onBack}
          seq={lastSeq}
          actionResultVersion={actionResultVersion}
        />
      </div>
    </div>
  )
}
