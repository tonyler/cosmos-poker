// @ts-ignore - pokersolver has no great types
import pokersolver from 'pokersolver'
import { SIT_OUT_AFTER, canPlayerRaise } from './table.js'
// @ts-ignore
const { Hand } = pokersolver

import type { TableState, ClientView, ClientPlayerView, LegalAction, Card, RevealedHand, ActionType } from './types.js'

/** Use the showdown evaluator with only the cards visible to this player. */
function currentHandName(hole: Card[], board: Card[]): string | undefined {
  const cards = [...hole, ...board]
  if (hole.length !== 2 || new Set(cards).size !== cards.length) return undefined
  try {
    return Hand.solve(cards).descr
  } catch {
    // Older recovered snapshots may contain an invalid card.
    return undefined
  }
}

export function getViewFor(state: TableState, userId: string): ClientView {
  const player = state.players.find(p => p.userId === userId)

  // Determine SB/BB from the most recent blinds_posted event in this hand
  let sbUserId: string | null = null
  let bbUserId: string | null = null
  for (let i = state.events.length - 1; i >= 0; i--) {
    const e = state.events[i]!
    if (e.type === 'blinds_posted') {
      sbUserId = (e.payload.sb as { userId: string }).userId
      bbUserId = (e.payload.bb as { userId: string }).userId
      break
    }
  }

  // Find where the current street starts in the event log
  let streetStartSeq = 0
  for (let i = state.events.length - 1; i >= 0; i--) {
    const e = state.events[i]!
    if (e.type === 'street_start' || e.type === 'blinds_posted') {
      streetStartSeq = e.seq
      break
    }
  }

  // Build map of each player's last action in the current street
  const lastActionMap = new Map<string, { type: ActionType; amount?: number }>()
  for (const e of state.events) {
    if (e.seq < streetStartSeq) continue
    if (e.type === 'action' && e.userId) {
      lastActionMap.set(e.userId, {
        type: (e.payload as { action: ActionType }).action,
        amount: (e.payload as { amount?: number }).amount,
      })
    }
  }

  // Build player views with role
  const players: ClientPlayerView[] = state.players.map(p => {
    let role: 'btn' | 'sb' | 'bb' | null = null
    if (p.seatIndex === state.buttonSeat) {
      role = 'btn'
    } else if (p.userId === sbUserId) {
      role = 'sb'
    } else if (p.userId === bbUserId) {
      role = 'bb'
    }
    return {
      userId: p.userId,
      seatIndex: p.seatIndex,
      stack: p.stack,
      currentBet: p.currentBet,
      status: p.status,
      isActing: state.actingUserId === p.userId,
      finishPlace: p.finishPlace,
      role,
      lastAction: lastActionMap.get(p.userId) ?? null,
    }
  })

  // Build revealed hands when the game ends.
  // 'showdown' is a transient engine state never stored; 'finished' is the stable terminal state.
  // Eliminated players retain their cards from the hand in which they busted.
  // Only score players dealt into *this* hand: mixing an old eliminated hand
  // with the current board can produce duplicate cards and crash pokersolver.
  let revealedHands: RevealedHand[] | undefined
  const lastHandStart = state.events.map(e => e.type).lastIndexOf('hand_start')
  const currentHandEvents = state.events.slice(lastHandStart + 1)
  const endedByFold = currentHandEvents.some(
    e => e.type === 'pot_awarded' && e.payload.reason === 'all_other_players_folded',
  )
  if ((state.street === 'showdown' || state.street === 'finished') && !endedByFold) {
    const currentHandPlayers = new Set(
      currentHandEvents
        .filter(e => e.type === 'cards_dealt' && e.userId)
        .map(e => e.userId!),
    )
    revealedHands = state.players
      .filter(p => currentHandPlayers.has(p.userId) && p.status !== 'folded' && p.holeCards.length > 0)
      .flatMap(p => {
        const allCards = [...p.holeCards, ...state.communityCards]
        // A damaged legacy snapshot must not let presentation-only hand
        // scoring take down the gateway. The engine itself never deals a
        // duplicate card; omit only the unsafe reveal if recovery encounters
        // corrupt historic state.
        if (new Set(allCards).size !== allCards.length) return []
        try {
          const hand = Hand.solve(allCards)
          const bestFive: Card[] = (hand.cards as any[]).map((c: any) => `${c.value}${c.suit}` as Card)
          return [{
            userId: p.userId,
            cards: p.holeCards,
            handName: hand.descr as string,
            bestFive,
          }]
        } catch {
          return []
        }
      })
  }

  const currentBlindLevel = state.blindStructure[Math.min(state.blindLevel, state.blindStructure.length - 1)]
  const levelEndsAt = state.levelStartedAt + currentBlindLevel.durationMs
  const roundAwards = currentHandEvents
    .filter(e => e.type === 'pot_awarded' && e.userId)
    .map(e => ({
      userId: e.userId!,
      amount: e.payload.amount as number,
      handName: e.payload.handName as string | undefined,
      reason: e.payload.reason as string | undefined,
    }))

  return {
    sngId: state.sngId,
    handNumber: state.handNumber,
    myUserId: userId,
    myHoleCards: player?.holeCards ?? [],
    myHandName: player && (player.status === 'active' || player.status === 'allin')
      ? currentHandName(player.holeCards, state.communityCards)
      : revealedHands?.find(hand => hand.userId === userId)?.handName,
    communityCards: state.communityCards,
    players,
    pots: state.pots,
    // `currentBet` intentionally excludes antes. Use totalInvested so clients
    // can display the real pot without accidentally treating antes as calls.
    potTotal: state.players.reduce((total, p) => total + p.totalInvested, 0),
    currentBet: state.currentBet,
    actingUserId: state.actingUserId,
    actingDeadline: state.actingDeadline,
    transitionEndsAt: state.transition?.deadline ?? null,
    street: state.street,
    legalActions: getLegalActions(state, userId),
    sittingOut: (state.players.find(p => p.userId === userId)?.missedTurns ?? 0) >= SIT_OUT_AFTER,
    minRaise: state.minRaise,
    blindLevel: currentBlindLevel,
    buttonSeat: state.buttonSeat,
    levelEndsAt,
    turnTimeoutMs: state.turnTimeoutMs,
    status: state.status,
    finishPlacements: state.finishPlacements,
    // A snapshot needs enough information to render the same completed-round
    // result as a live pot_awarded event, but never exposes it mid-hand.
    roundAwards: roundAwards.length > 0 ? roundAwards : undefined,
    revealedHands,
  }
  // CRITICAL: deck and shuffleSeed are NOT included
}

function getLegalActions(state: TableState, userId: string): LegalAction[] {
  if (state.actingUserId !== userId) return []

  const player = state.players.find(p => p.userId === userId)
  if (!player || player.status !== 'active') return []

  const actions: LegalAction[] = []
  const callAmount = state.currentBet - player.currentBet
  const bigBlind = state.blindStructure[state.blindLevel]?.bigBlind ?? 1

  // A personal all-in cannot receive this view as an acting player.
  actions.push({ action: 'fold' })

  // check: if no bet to call
  if (callAmount === 0) {
    actions.push({ action: 'check' })
  }

  // call: if there's a bet and player can call (not already all-in)
  if (callAmount > 0 && player.stack > 0) {
    actions.push({ action: 'call', minAmount: Math.min(callAmount, player.stack) })
  }

  // bet: if no current bet
  if (state.currentBet === 0 && player.stack > 0) {
    const minBet = Math.min(bigBlind, player.stack)
    actions.push({ action: 'bet', minAmount: minBet, maxAmount: player.stack })
  }

  const mayRaise = canPlayerRaise(state, userId)

  // raise: if there's a current bet and betting is open for this player
  if (state.currentBet > 0 && player.stack > 0 && mayRaise) {
    const minRaiseTotal = state.currentBet + state.minRaise
    const minRaiseNet = minRaiseTotal - player.currentBet  // what the player needs to add
    if (minRaiseNet < player.stack) {
      // Player can actually raise (not just call or be forced to all-in)
      actions.push({ action: 'raise', minAmount: minRaiseNet, maxAmount: player.stack })
    }
  }

  // allin: allowed when player may raise, or when all-in is a short/exact call (<= callAmount)
  if (player.stack > 0 && (mayRaise || player.stack <= callAmount)) {
    actions.push({ action: 'allin', minAmount: player.stack, maxAmount: player.stack })
  }

  return actions
}
