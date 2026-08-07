import type { TableState, ClientView, ClientPlayerView, LegalAction, Card } from './types.js'

export function getViewFor(state: TableState, userId: string): ClientView {
  const player = state.players.find(p => p.userId === userId)

  // Build revealed hands for showdown
  let revealedHands: { userId: string; cards: Card[] }[] | undefined
  if (state.street === 'showdown' || state.street === 'finished') {
    revealedHands = state.players
      .filter(p => p.status !== 'folded' && p.status !== 'eliminated' && p.holeCards.length > 0)
      .map(p => ({ userId: p.userId, cards: p.holeCards }))
  }

  const players: ClientPlayerView[] = state.players.map(p => ({
    userId: p.userId,
    seatIndex: p.seatIndex,
    stack: p.stack,
    currentBet: p.currentBet,
    status: p.status,
    isActing: state.actingUserId === p.userId,
    finishPlace: p.finishPlace,
  }))

  const currentBlindLevel = state.blindStructure[Math.min(state.blindLevel, state.blindStructure.length - 1)]

  return {
    sngId: state.sngId,
    handNumber: state.handNumber,
    myUserId: userId,
    myHoleCards: player?.holeCards ?? [],
    communityCards: state.communityCards,
    players,
    pots: state.pots,
    currentBet: state.currentBet,
    actingUserId: state.actingUserId,
    actingDeadline: state.actingDeadline,
    street: state.street,
    legalActions: getLegalActions(state, userId),
    minRaise: state.minRaise,
    blindLevel: currentBlindLevel,
    status: state.status,
    finishPlacements: state.finishPlacements,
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

  // fold always available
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

  // raise: if there's a current bet
  if (state.currentBet > 0 && player.stack > 0) {
    const minRaiseTotal = state.currentBet + state.minRaise
    const minRaiseNet = minRaiseTotal - player.currentBet  // what the player needs to add
    if (minRaiseNet < player.stack) {
      // Player can actually raise (not just call or be forced to all-in)
      actions.push({ action: 'raise', minAmount: minRaiseNet, maxAmount: player.stack })
    }
  }

  // allin: always available if not already all-in
  if (player.stack > 0) {
    actions.push({ action: 'allin', minAmount: player.stack, maxAmount: player.stack })
  }

  return actions
}
