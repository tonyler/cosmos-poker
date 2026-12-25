import { randomBytes } from 'node:crypto'
import type {
  TableConfig,
  TableState,
  PlayerState,
  PlayerAction,
  ActionResult,
  GameEvent,
  Street,
  BlindLevel,
  Pot,
  Card,
} from './types.js'
import { freshDeck, shuffle, deal, commitSeed } from './deck.js'
import { buildPots, awardPots } from './pots.js'
// @ts-ignore - pokersolver has no great types
import pokersolver from 'pokersolver'
// @ts-ignore
const { Hand } = pokersolver

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nextSeq(events: GameEvent[]): number {
  return events.length
}

function addEvent(
  events: GameEvent[],
  type: string,
  payload: Record<string, unknown>,
  at: number,
  userId?: string,
): GameEvent[] {
  return [
    ...events,
    { seq: events.length, type, userId, payload, at },
  ]
}

/** Players that are still in the hand (not folded, not eliminated). */
function activePlayers(players: PlayerState[]): PlayerState[] {
  return players.filter(p => p.status === 'active' || p.status === 'allin')
}

/** Players that can still act (active, not all-in). */
function actionablePlayers(players: PlayerState[]): PlayerState[] {
  return players.filter(p => p.status === 'active')
}

/**
 * Returns players in clockwise order starting AFTER the given seat index.
 * Works correctly wrapping around.
 */
function playersAfterSeat(players: PlayerState[], seatIndex: number): PlayerState[] {
  const sorted = [...players].sort((a, b) => a.seatIndex - b.seatIndex)
  const afterIdx = sorted.findIndex(p => p.seatIndex > seatIndex)
  if (afterIdx === -1) return sorted  // wrap around: all seats before, so start from beginning
  return [...sorted.slice(afterIdx), ...sorted.slice(0, afterIdx)]
}

/**
 * Build the acting queue for a betting round.
 * Includes only 'active' players (not folded, not all-in).
 * Order: clockwise starting from the given seat (exclusive).
 */
function buildActingQueue(
  players: PlayerState[],
  startAfterSeat: number,
  excludeUserId?: string,
): string[] {
  return playersAfterSeat(
    players.filter(p => p.status === 'active'),
    startAfterSeat,
  )
    .filter(p => !excludeUserId || p.userId !== excludeUserId)
    .map(p => p.userId)
}

function getCurrentBlind(state: TableState): BlindLevel {
  return state.blindStructure[Math.min(state.blindLevel, state.blindStructure.length - 1)]
}

function getSeatForUser(players: PlayerState[], userId: string): number {
  return players.find(p => p.userId === userId)!.seatIndex
}

/** Order simultaneous busts worst-place first: smallest starting stack finishes lowest (tie: higher seatIndex first). */
function sortBustingPlayers(busting: PlayerState[]): PlayerState[] {
  return [...busting].sort(
    (a, b) => (a.bustStartingStack ?? 0) - (b.bustStartingStack ?? 0) || b.seatIndex - a.seatIndex,
  )
}

/** Whether `userId` may raise on the current street (false if they already acted on the last full bet/raise). */
export function canPlayerRaise(state: TableState, userId: string): boolean {
  const acted = state.actedOnFullBet ?? []
  return !acted.includes(userId)
}

// ---------------------------------------------------------------------------
// Chip conservation invariant
// ---------------------------------------------------------------------------

function assertChipConservation(state: TableState): void {
  // Pots are rebuilt from totalInvested on the fly (buildPots reads but does
  // not consume totalInvested), so counting both would double-count.  The
  // invariant is simply: every chip is either in a player's stack or tracked
  // in their totalInvested for the current hand.  After showdown both
  // totalInvested and pots are zeroed and chips return to stacks.
  const total = state.players.reduce((sum, p) => sum + p.stack + p.totalInvested, 0)
  if (total !== state.initialChipTotal) {
    throw new Error(`Chip conservation violated: expected ${state.initialChipTotal}, got ${total}`)
  }
}

// ---------------------------------------------------------------------------
// Street transitions
// ---------------------------------------------------------------------------

/**
 * Finalize current street bets into pots using totalInvested.
 * Returns new pots and players with currentBet reset to 0.
 */
function finalizeStreetBets(
  players: PlayerState[],
): { players: PlayerState[]; pots: Pot[] } {
  // Build pots from total invested (accounts for all streets)
  const newPots = buildPots(players)
  const resetPlayers = players.map(p => ({ ...p, currentBet: 0 }))
  return { players: resetPlayers, pots: newPots }
}

/**
 * Build postflop acting queue: clockwise from SB (first active player after button).
 */
function buildPostflopQueue(players: PlayerState[], buttonSeat: number): string[] {
  return playersAfterSeat(
    players.filter(p => p.status === 'active'),
    buttonSeat,
  ).map(p => p.userId)
}

function advanceStreet(state: TableState, now: number): TableState {
  const { players, pots } = finalizeStreetBets(state.players)
  let deck = state.deck
  let communityCards = [...state.communityCards]
  let street: Street = state.street
  let events = state.events

  switch (state.street) {
    case 'preflop': {
      const { cards, remaining } = deal(deck, 3)
      deck = remaining
      communityCards = cards
      street = 'flop'
      events = addEvent(events, 'street_start', { street: 'flop', communityCards }, now)
      break
    }
    case 'flop': {
      const { cards, remaining } = deal(deck, 1)
      deck = remaining
      communityCards = [...communityCards, ...cards]
      street = 'turn'
      events = addEvent(events, 'street_start', { street: 'turn', communityCards }, now)
      break
    }
    case 'turn': {
      const { cards, remaining } = deal(deck, 1)
      deck = remaining
      communityCards = [...communityCards, ...cards]
      street = 'river'
      events = addEvent(events, 'street_start', { street: 'river', communityCards }, now)
      break
    }
    case 'river': {
      // Go to showdown
      const showdownResult = resolveShowdown({ ...state, players, pots, deck, communityCards, events }, now)
      assertChipConservation(showdownResult)
      return showdownResult
    }
    default:
      return state
  }

  // Build new acting queue for this street
  const queue = buildPostflopQueue(players, state.buttonSeat)
  const actingUserId = queue[0] ?? null
  const blind = getCurrentBlind(state)

  // Tests and replay callers can opt out with the default zero delay. Live
  // rooms pause here so a newly dealt street is never hidden by an active
  // player's countdown.
  if (state.streetTransitionMs > 0 && actingUserId) {
    return {
      ...state,
      deck, communityCards, players, pots, street,
      currentBet: 0,
      minRaise: blind.bigBlind,
      fullBetLevel: 0,
      actedOnFullBet: [],
      actingQueue: queue,
      actingUserId: null,
      actingDeadline: null,
      transition: { kind: 'street', deadline: now + state.streetTransitionMs },
      events,
    }
  }

  return {
    ...state,
    deck,
    communityCards,
    players,
    pots,
    street,
    currentBet: 0,
    minRaise: blind.bigBlind,
    fullBetLevel: 0,
    actedOnFullBet: [],
    actingQueue: queue.slice(1),
    actingUserId,
    actingDeadline: actingUserId ? now + state.turnTimeoutMs : null,
    transition: null,
    events,
  }
}

/**
 * @param extraHoldMs added to the post-showdown pause. A run-out deals several
 *   streets in one step; clients reveal them one at a time inside this pause.
 */
function resolveShowdown(state: TableState, now: number, extraHoldMs = 0): TableState {
  let events = addEvent(state.events, 'street_start', {
    street: 'showdown',
    communityCards: state.communityCards,
  }, now)

  // Only emit seed_reveal when every dealt player reached showdown (no mucked
  // hands to expose). Live streams and hand-history still suppress seed_reveal.
  if (!state.players.some(p => p.status === 'folded')) {
    events = addEvent(events, 'seed_reveal', { seed: state.shuffleSeed }, now)
  }

  // Award pots
  const buttonSeat = state.buttonSeat
  const winnings = awardPots(state.pots, state.players, state.communityCards, buttonSeat)

  // Update player stacks
  let players = state.players.map(p => ({
    ...p,
    stack: p.stack + (winnings.get(p.userId) ?? 0),
    totalInvested: 0,
    currentBet: 0,
  }))

  // Emit one pot_awarded per winner with their total winnings across all pots.
  // Emitting per-pot was wrong: a player eligible for N pots would get N events
  // each carrying their full total, causing the client to multiply the amount by N.
  for (const [uid, amount] of winnings.entries()) {
    const winner = state.players.find(p => p.userId === uid)
    let handName: string | undefined
    if (winner) {
      try {
        handName = Hand.solve([...winner.holeCards, ...state.communityCards]).descr as string
      } catch {
        // The payout remains valid even if presentation-only hand naming fails.
      }
    }
    events = addEvent(events, 'pot_awarded', { amount, reason: 'showdown', handName }, now, uid)
  }

  // Find eliminated players (stack === 0)
  const bustingPlayers = players.filter(p => p.stack === 0 && p.status !== 'eliminated')

  // Determine current surviving count (before eliminations)
  const currentlyActive = players.filter(
    p => p.status !== 'eliminated' && p.stack > 0,
  ).length
  const bustCount = bustingPlayers.length

  // Sort busting players worst-place first so larger bustStartingStack finishes higher (lower place number)
  const sortedBusting = sortBustingPlayers(bustingPlayers)

  let finishPlacements = [...state.finishPlacements]
  const totalRemaining = currentlyActive + bustCount

  for (let i = 0; i < sortedBusting.length; i++) {
    const place = totalRemaining - i
    const p = sortedBusting[i]
    finishPlacements = [...finishPlacements, { userId: p.userId, place }]
    events = addEvent(events, 'player_eliminated', { finishPlace: place }, now, p.userId)
  }

  players = players.map(p => {
    const place = finishPlacements.find(fp => fp.userId === p.userId && !state.finishPlacements.find(sp => sp.userId === p.userId))
    if (place && p.stack === 0) {
      return { ...p, status: 'eliminated' as const, finishPlace: place.place }
    }
    return p
  })

  // Check if game is over
  const stillAlive = players.filter(p => p.status !== 'eliminated' && p.stack > 0)
  if (stillAlive.length <= 1) {
    // Award first place
    const winner = stillAlive[0]
    if (winner) {
      finishPlacements = [...finishPlacements, { userId: winner.userId, place: 1 }]
      players = players.map(p =>
        p.userId === winner.userId
          ? { ...p, finishPlace: 1, status: 'eliminated' as const }
          : p,
      )
      events = addEvent(events, 'player_eliminated', { finishPlace: 1 }, now, winner.userId)
    }
    events = addEvent(events, 'table_finished', { placements: finishPlacements }, now)
    return {
      ...state,
      players,
      pots: [],
      street: 'finished',
      actingUserId: null,
      actingDeadline: null,
      actingQueue: [],
      finishPlacements,
      status: 'finished',
      events,
    }
  }

  // Hold the completed board on screen. The gateway tick starts the next hand
  // only after this server-owned pause, so no player can time out behind a
  // result overlay.
  const resolved = {
    ...state,
    players,
    pots: [],
    currentBet: 0,
    actingQueue: [],
    actingUserId: null,
    actingDeadline: null,
    finishPlacements,
    events,
  }
  return state.showdownTransitionMs > 0
    ? { ...resolved, street: 'showdown' as const, transition: { kind: 'next_hand', deadline: now + state.showdownTransitionMs + extraHoldMs } }
    : startNextHand({ ...resolved, transition: null }, now)
}

function startNextHand(state: TableState, now: number): TableState {
  const alivePlayers = state.players.filter(p => p.status !== 'eliminated' && p.stack > 0)
  // Nobody left is playing: chips would only pass back and forth forever.
  if (alivePlayers.every(isSittingOut)) return finishByChips(state, now)
  // Everyone else has been away a while: the one player still here wins.
  const playing = alivePlayers.filter(p => !isSittingOut(p))
  if (playing.length === 1 && state.aloneSince != null && now - state.aloneSince >= LAST_PLAYER_WINS_AFTER_MS) {
    return finishByChips(state, now, playing[0]!.userId)
  }

  // Advance button clockwise among alive players
  const sortedAlive = [...alivePlayers].sort((a, b) => a.seatIndex - b.seatIndex)
  const currentButtonIdx = sortedAlive.findIndex(p => p.seatIndex >= state.buttonSeat)
  const nextButtonPlayer = sortedAlive[(currentButtonIdx + 1) % sortedAlive.length]
  const newButtonSeat = nextButtonPlayer.seatIndex

  const newHandNumber = state.handNumber + 1

  // Deal new cards
  const freshD = freshDeck()
  const { shuffled, seed } = shuffle(freshD)

  let deck = shuffled
  let events = state.events

  events = addEvent(events, 'hand_start', {
    handNumber: newHandNumber,
    buttonSeat: newButtonSeat,
    blindLevel: state.blindLevel,
    seedCommitment: commitSeed(seed),
  }, now)

  // Reset player states
  let players: PlayerState[] = state.players.map(p => {
    if (p.status === 'eliminated') return p
    return {
      ...p,
      holeCards: [],
      status: 'active' as const,
      currentBet: 0,
      totalInvested: 0,
      bustStartingStack: p.stack,
    }
  })

  const activeSorted = playersAfterSeat(
    players.filter(p => p.status === 'active'),
    newButtonSeat - 1,
  )

  // Deal hole cards
  for (const p of activeSorted) {
    const { cards, remaining } = deal(deck, 2)
    deck = remaining
    players = players.map(q =>
      q.userId === p.userId ? { ...q, holeCards: cards } : q,
    )
    events = addEvent(events, 'cards_dealt', { cards }, now, p.userId)
  }

  const blind = getCurrentBlind({ ...state, blindLevel: state.blindLevel })

  // Post antes
  if (blind.ante > 0) {
    const antePayments: { userId: string; amount: number }[] = []
    players = players.map(p => {
      if (p.status !== 'active') return p
      const anteAmt = Math.min(blind.ante, p.stack)
      antePayments.push({ userId: p.userId, amount: anteAmt })
      const newStack = p.stack - anteAmt
      return {
        ...p,
        stack: newStack,
        totalInvested: p.totalInvested + anteAmt,
        // Antes are dead money: they belong in the pot but must never reduce
        // the amount a player owes to call the live preflop blind/bet.
        currentBet: p.currentBet,
        status: newStack === 0 ? 'allin' as const : 'active' as const,
      }
    })
    events = addEvent(events, 'antes_posted', { payments: antePayments }, now)
  }

  // Post blinds
  // Determine blind positions from everyone dealt into this hand, not just
  // players still able to act. Antes can put a player all-in before blinds;
  // they still occupy their blind position (and may simply post zero more).
  const handPlayers = players.filter(p => p.status !== 'eliminated')
  const isHeadsUp = handPlayers.length === 2

  let sbPlayer: PlayerState
  let bbPlayer: PlayerState

  if (isHeadsUp) {
    // Heads-up: button = SB
    sbPlayer = players.find(p => p.seatIndex === newButtonSeat && p.status !== 'eliminated')!
    const others = handPlayers.filter(p => p.seatIndex !== newButtonSeat)
    bbPlayer = players.find(p => p.userId === others[0].userId)!
  } else {
    // SB = first active player after button
    const afterButton = playersAfterSeat(
      handPlayers,
      newButtonSeat,
    )
    sbPlayer = players.find(p => p.userId === afterButton[0].userId)!
    bbPlayer = players.find(p => p.userId === afterButton[1].userId)!
  }

  // Post SB
  const sbAmt = Math.min(blind.smallBlind, sbPlayer.stack)
  players = players.map(p => {
    if (p.userId !== sbPlayer.userId) return p
    const newStack = p.stack - sbAmt
    return {
      ...p,
      stack: newStack,
      currentBet: p.currentBet + sbAmt,
      totalInvested: p.totalInvested + sbAmt,
      status: newStack === 0 ? 'allin' as const : 'active' as const,
    }
  })

  // Post BB
  const bbAmt = Math.min(blind.bigBlind, bbPlayer.stack)
  players = players.map(p => {
    if (p.userId !== bbPlayer.userId) return p
    const newStack = p.stack - bbAmt
    return {
      ...p,
      stack: newStack,
      currentBet: p.currentBet + bbAmt,
      totalInvested: p.totalInvested + bbAmt,
      status: newStack === 0 ? 'allin' as const : 'active' as const,
    }
  })

  events = addEvent(events, 'blinds_posted', {
    sb: { userId: sbPlayer.userId, amount: sbAmt },
    bb: { userId: bbPlayer.userId, amount: bbAmt },
  }, now)

  // Build preflop acting queue
  // After BB, all active players get to act. BB acts last.
  let preflopQueue: string[]
  if (isHeadsUp) {
    // Heads-up preflop: SB (button) acts first, BB acts last
    preflopQueue = players
      .filter(p => p.status === 'active')
      .sort((a, b) => {
        // SB first, then BB
        if (a.userId === sbPlayer.userId) return -1
        if (b.userId === sbPlayer.userId) return 1
        return 0
      })
      .map(p => p.userId)
  } else {
    // After BB, clockwise, BB is last
    const afterBB = playersAfterSeat(
      players.filter(p => p.status === 'active'),
      bbPlayer.seatIndex,
    )
    // A short-stacked BB can already be all-in after posting. They have no
    // decision left, so must never be queued as an actor.
    preflopQueue = [
      ...afterBB.map(p => p.userId),
      ...(players.find(p => p.userId === bbPlayer.userId)?.status === 'active' ? [bbPlayer.userId] : []),
    ]
  }

  const actingUserId = preflopQueue[0] ?? null

  const initialCurrentBet = Math.max(0, ...players.map(p => p.currentBet))
  const nextHand: TableState = {
    ...state,
    handNumber: newHandNumber,
    buttonSeat: newButtonSeat,
    deck,
    shuffleSeed: seed,
    players,
    communityCards: [],
    pots: [],
    street: 'preflop',
    // A short or ante-all-in BB may post less than the SB (or zero). The live
    // amount to call is always the largest current-street contribution.
    currentBet: initialCurrentBet,
    minRaise: blind.bigBlind,
    fullBetLevel: initialCurrentBet,
    actedOnFullBet: [],
    actingQueue: preflopQueue.slice(1),
    actingUserId,
    actingDeadline: actingUserId ? now + state.turnTimeoutMs : null,
    transition: null,
    events,
  }
  return resolveNoActionableHand(nextHand, now)
}

// ---------------------------------------------------------------------------
// createTable
// ---------------------------------------------------------------------------

export function createTable(
  config: TableConfig,
  now: number,
  dealtCards?: Card[][],
): TableState {
  const blind = config.blindStructure[0]

  const freshD = freshDeck()
  let shuffleResult: { shuffled: Card[]; seed: string }
  let deck: Card[]
  let shuffleSeed: string

  if (dealtCards) {
    // Replay mode: use pre-dealt cards
    deck = freshD  // Won't be used for hole cards
    shuffleSeed = 'replay'
  } else {
    shuffleResult = shuffle(freshD)
    deck = shuffleResult.shuffled
    shuffleSeed = shuffleResult.seed
  }

  let events: GameEvent[] = []

  events = addEvent(events, 'hand_start', {
    handNumber: 1,
    buttonSeat: config.buttonSeat,
    blindLevel: 0,
    seedCommitment: shuffleSeed === 'replay' ? null : commitSeed(shuffleSeed),
  }, now)

  // Create initial player states
  let players: PlayerState[] = config.seats.map(seat => ({
    userId: seat.userId,
    seatIndex: seat.seatIndex,
    stack: seat.startingChips,
    holeCards: [],
    status: 'active' as const,
    currentBet: 0,
    totalInvested: 0,
    bustStartingStack: seat.startingChips,
  }))

  // Deal hole cards clockwise starting after button
  const dealOrder = playersAfterSeat(players, config.buttonSeat)

  if (dealtCards) {
    // Use pre-dealt cards for replay
    for (let i = 0; i < dealOrder.length; i++) {
      const p = dealOrder[i]
      const cards = dealtCards[i] ?? []
      players = players.map(q =>
        q.userId === p.userId ? { ...q, holeCards: cards } : q,
      )
      events = addEvent(events, 'cards_dealt', { cards }, now, p.userId)
    }
  } else {
    for (const p of dealOrder) {
      const { cards, remaining } = deal(deck, 2)
      deck = remaining
      players = players.map(q =>
        q.userId === p.userId ? { ...q, holeCards: cards } : q,
      )
      events = addEvent(events, 'cards_dealt', { cards }, now, p.userId)
    }
  }

  // Post antes
  if (blind.ante > 0) {
    const antePayments: { userId: string; amount: number }[] = []
    players = players.map(p => {
      const anteAmt = Math.min(blind.ante, p.stack)
      antePayments.push({ userId: p.userId, amount: anteAmt })
      const newStack = p.stack - anteAmt
      return {
        ...p,
        stack: newStack,
        totalInvested: p.totalInvested + anteAmt,
        // Antes are dead money, not part of the live preflop bet.
        currentBet: p.currentBet,
        status: newStack === 0 ? 'allin' as const : 'active' as const,
      }
    })
    events = addEvent(events, 'antes_posted', { payments: antePayments }, now)
  }

  const handPlayers = players.filter(p => p.status !== 'eliminated')
  const isHeadsUp = handPlayers.length === 2

  let sbPlayer: PlayerState
  let bbPlayer: PlayerState

  if (isHeadsUp) {
    // Heads-up: button = SB
    sbPlayer = players.find(p => p.seatIndex === config.buttonSeat)!
    bbPlayer = players.find(p => p.seatIndex !== config.buttonSeat)!
  } else {
    const afterButton = playersAfterSeat(handPlayers, config.buttonSeat)
    sbPlayer = players.find(p => p.userId === afterButton[0].userId)!
    bbPlayer = players.find(p => p.userId === afterButton[1].userId)!
  }

  // Post SB
  const sbAmt = Math.min(blind.smallBlind, sbPlayer.stack)
  players = players.map(p => {
    if (p.userId !== sbPlayer.userId) return p
    const newStack = p.stack - sbAmt
    return {
      ...p,
      stack: newStack,
      currentBet: p.currentBet + sbAmt,
      totalInvested: p.totalInvested + sbAmt,
      status: newStack === 0 ? 'allin' as const : 'active' as const,
    }
  })

  // Post BB
  const bbAmt = Math.min(blind.bigBlind, bbPlayer.stack)
  players = players.map(p => {
    if (p.userId !== bbPlayer.userId) return p
    const newStack = p.stack - bbAmt
    return {
      ...p,
      stack: newStack,
      currentBet: p.currentBet + bbAmt,
      totalInvested: p.totalInvested + bbAmt,
      status: newStack === 0 ? 'allin' as const : 'active' as const,
    }
  })

  events = addEvent(events, 'blinds_posted', {
    sb: { userId: sbPlayer.userId, amount: sbAmt },
    bb: { userId: bbPlayer.userId, amount: bbAmt },
  }, now)

  // Build preflop acting queue
  let preflopQueue: string[]
  if (isHeadsUp) {
    // Heads-up preflop: SB (button) acts first, BB acts last
    const activePlayers2 = players.filter(p => p.status === 'active')
    preflopQueue = activePlayers2
      .sort((a, b) => {
        if (a.userId === sbPlayer.userId) return -1
        if (b.userId === sbPlayer.userId) return 1
        return 0
      })
      .map(p => p.userId)
  } else {
    // After BB clockwise, BB is last
    const afterBB = playersAfterSeat(
      players.filter(p => p.status === 'active'),
      bbPlayer.seatIndex,
    )
    // A short-stacked BB can already be all-in after posting. They have no
    // decision left, so must never be queued as an actor.
    preflopQueue = [
      ...afterBB.map(p => p.userId),
      ...(players.find(p => p.userId === bbPlayer.userId)?.status === 'active' ? [bbPlayer.userId] : []),
    ]
  }

  const actingUserId = preflopQueue[0] ?? null

  const initialChipTotal = config.seats.reduce((sum, s) => sum + s.startingChips, 0)

  const initialCurrentBet = Math.max(0, ...players.map(p => p.currentBet))
  const initialHand: TableState = {
    sngId: config.sngId,
    handNumber: 1,
    buttonSeat: config.buttonSeat,
    blindLevel: 0,
    blindStructure: config.blindStructure,
    levelStartedAt: now,
    turnTimeoutMs: config.turnTimeoutMs,
    streetTransitionMs: config.streetTransitionMs ?? 0,
    showdownTransitionMs: config.showdownTransitionMs ?? 0,
    deck,
    shuffleSeed,
    players,
    communityCards: [],
    pots: [],
    street: 'preflop',
    // A short or ante-all-in BB may post less than the SB (or zero). The live
    // amount to call is always the largest current-street contribution.
    currentBet: initialCurrentBet,
    minRaise: blind.bigBlind,
    fullBetLevel: initialCurrentBet,
    actedOnFullBet: [],
    actingQueue: preflopQueue.slice(1),
    actingUserId,
    actingDeadline: actingUserId ? now + config.turnTimeoutMs : null,
    transition: null,
    events,
    initialChipTotal,
    finishPlacements: [],
    status: 'running',
  }
  return resolveNoActionableHand(initialHand, now)
}

/**
 * A forced ante/blind can put every remaining player all-in before anyone is
 * dealt an action. Schedule its runout through tick rather than resolving it
 * recursively: a tied forced all-in can otherwise immediately create another
 * forced all-in hand.
 */
function resolveNoActionableHand(state: TableState, now: number): TableState {
  if (state.actingUserId) return state
  const inHand = activePlayers(state.players)
  if (inHand.length === 1) return awardUncontestedPot(state, now)
  if (inHand.length > 1 && actionablePlayers(state.players).length === 0) {
    return { ...state, transition: { kind: 'forced_runout', deadline: now } }
  }
  return state
}

// ---------------------------------------------------------------------------
// applyAction
// ---------------------------------------------------------------------------

/** A player who lets time run out this many turns in a row sits out: their
 * turns are played instantly (check or fold) until they act or come back. */
export const SIT_OUT_AFTER = 3

/** When everyone else has been sitting out this long, the table ends at the
 * next hand and the one player still here wins. */
export const LAST_PLAYER_WINS_AFTER_MS = 2 * 60_000

/** Start or stop the clock for LAST_PLAYER_WINS_AFTER_MS. */
function trackAlone(state: TableState, now: number): TableState {
  if (state.status === 'finished') return state
  // All-in mid-hand is still in: chips behind are 0 only until the pot is paid.
  const alive = state.players.filter(p => p.status !== 'eliminated' && (p.stack > 0 || p.status === 'allin'))
  const playing = alive.filter(p => !isSittingOut(p)).length
  const aloneSince = alive.length > 1 && playing === 1 ? (state.aloneSince ?? now) : null
  return aloneSince === (state.aloneSince ?? null) ? state : { ...state, aloneSince }
}

export function isSittingOut(player: PlayerState): boolean {
  return (player.missedTurns ?? 0) >= SIT_OUT_AFTER
}

function setMissedTurns(state: TableState, userId: string, missedTurns: number): TableState {
  return {
    ...state,
    players: state.players.map(p => p.userId === userId ? { ...p, missedTurns } : p),
  }
}

/** The player is here: stop sitting them out. */
export function markPresent(state: TableState, userId: string): TableState {
  const player = state.players.find(p => p.userId === userId)
  return player && (player.missedTurns ?? 0) > 0 ? setMissedTurns(state, userId, 0) : state
}

/** A player's own action. Acting also brings a sitting-out player back. */
export function applyAction(state: TableState, action: PlayerAction, now: number): ActionResult {
  const result = applyTurn(state, action, now)
  if (result.ok) {
    assertChipConservation(result.state)
    return { ok: true, state: markPresent(result.state, action.userId) }
  }
  return result
}

function applyTurn(
  state: TableState,
  action: PlayerAction,
  now: number,
  automatic?: 'timeout' | 'sitting_out',
): ActionResult {
  if (state.status === 'finished') {
    return { ok: false, reason: 'Table is finished' }
  }

  const player = state.players.find(p => p.userId === action.userId)
  if (!player) {
    return { ok: false, reason: 'Player not found' }
  }

  if (player.status === 'eliminated') {
    return { ok: false, reason: 'Player is eliminated' }
  }

  if (player.status === 'folded') {
    return { ok: false, reason: 'Player has folded' }
  }

  if (state.actingUserId !== action.userId) {
    return { ok: false, reason: 'Not your turn' }
  }

  if (player.status === 'allin') {
    return { ok: false, reason: 'Player is already all-in' }
  }

  const blind = getCurrentBlind(state)
  const callAmount = state.currentBet - player.currentBet

  // Validate action
  switch (action.action) {
    case 'check':
      if (callAmount !== 0) {
        return { ok: false, reason: 'Cannot check: there is a bet to call' }
      }
      break
    case 'call':
      if (callAmount <= 0) {
        return { ok: false, reason: 'Nothing to call' }
      }
      break
    case 'fold':
      // A player who is personally all-in is rejected earlier; other players
      // may still fold to an opponent's all-in.
      break
    case 'bet':
      if (state.currentBet !== 0) {
        return { ok: false, reason: 'Cannot bet: use raise instead' }
      }
      if (!action.amount || action.amount < blind.bigBlind) {
        if (action.amount !== player.stack) {
          return { ok: false, reason: `Bet must be at least ${blind.bigBlind}` }
        }
      }
      if (action.amount! > player.stack) {
        return { ok: false, reason: 'Bet exceeds stack' }
      }
      break
    case 'raise': {
      if (state.currentBet === 0) {
        return { ok: false, reason: 'Cannot raise: no bet to raise. Use bet.' }
      }
      if (!canPlayerRaise(state, action.userId)) {
        return { ok: false, reason: 'Cannot raise: betting was not reopened' }
      }
      const minRaiseTotal = state.currentBet + state.minRaise
      const minRaiseNet = minRaiseTotal - player.currentBet
      if (!action.amount) {
        return { ok: false, reason: 'Raise amount required' }
      }
      if (action.amount > player.stack) {
        return { ok: false, reason: 'Raise exceeds stack' }
      }
      // amount is the total NEW chips to put in (net of already committed this street)
      // The new total bet = player.currentBet + action.amount
      const newTotalBet = player.currentBet + action.amount
      if (newTotalBet < minRaiseTotal && action.amount < player.stack) {
        return {
          ok: false,
          reason: `Raise must be at least ${minRaiseNet} (to total ${minRaiseTotal}). Got ${action.amount}`,
        }
      }
      break
    }
    case 'allin':
      if (player.stack === 0) {
        return { ok: false, reason: 'No chips to go all-in with' }
      }
      if (!canPlayerRaise(state, action.userId) && player.currentBet + player.stack > state.currentBet) {
        return { ok: false, reason: 'Cannot raise: betting was not reopened' }
      }
      break
    default:
      return { ok: false, reason: `Unknown action: ${action.action}` }
  }

  // Apply action (immutably)
  let players = state.players
  let currentBet = state.currentBet
  let minRaise = state.minRaise
  let fullBetLevel = state.fullBetLevel ?? state.currentBet
  let actedOnFullBet = state.actedOnFullBet ?? []
  let actingQueue = state.actingQueue
  let events = state.events

  const applyChips = (userId: string, amount: number, goAllin: boolean): PlayerState[] => {
    return players.map(p => {
      if (p.userId !== userId) return p
      const newStack = p.stack - amount
      return {
        ...p,
        stack: newStack,
        currentBet: p.currentBet + amount,
        totalInvested: p.totalInvested + amount,
        status: goAllin || newStack === 0 ? 'allin' as const : 'active' as const,
      }
    })
  }

  let didIncreaseBet = false    // Did this action raise currentBet (requiring others to call/fold)?
  let didReopenBetting = false  // Did this action meet/exceed a full bet/raise (reopening raises)?

  switch (action.action) {
    case 'fold': {
      players = players.map(p =>
        p.userId === action.userId ? { ...p, status: 'folded' as const } : p,
      )
      events = addEvent(events, 'action', { action: 'fold', ...(automatic ? { automatic } : {}) }, now, action.userId)
      break
    }
    case 'check': {
      events = addEvent(events, 'action', { action: 'check', ...(automatic ? { automatic } : {}) }, now, action.userId)
      break
    }
    case 'call': {
      const toCall = Math.min(callAmount, player.stack)
      players = applyChips(action.userId, toCall, toCall === player.stack)
      events = addEvent(events, 'action', { action: 'call', amount: toCall }, now, action.userId)
      break
    }
    case 'bet': {
      const betAmt = action.amount!
      players = applyChips(action.userId, betAmt, betAmt === player.stack)
      const newTotalBet = player.currentBet + betAmt
      if (newTotalBet > currentBet) {
        didIncreaseBet = true
        if (newTotalBet >= fullBetLevel + minRaise) {
          minRaise = newTotalBet - fullBetLevel
          fullBetLevel = newTotalBet
          didReopenBetting = true
        }
        currentBet = newTotalBet
      }
      events = addEvent(events, 'action', { action: 'bet', amount: betAmt }, now, action.userId)
      break
    }
    case 'raise': {
      const raiseAmt = action.amount!  // net chips to add
      players = applyChips(action.userId, raiseAmt, raiseAmt === player.stack)
      const oldCurrentBet = currentBet
      const newCurrentBet = player.currentBet + raiseAmt
      if (newCurrentBet > currentBet) {
        didIncreaseBet = true
        // Full raise reopens betting; partial all-in raise requires others to call/fold without reopening raises
        const isFullRaise = newCurrentBet >= fullBetLevel + minRaise
        if (isFullRaise) {
          minRaise = Math.max(minRaise, newCurrentBet - oldCurrentBet)
          fullBetLevel = newCurrentBet
          didReopenBetting = true
        }
        currentBet = newCurrentBet
      }
      events = addEvent(events, 'action', { action: 'raise', amount: raiseAmt }, now, action.userId)
      break
    }
    case 'allin': {
      const allInAmt = player.stack
      const newTotalBet = player.currentBet + allInAmt
      const oldCurrentBet = currentBet

      players = applyChips(action.userId, allInAmt, true)

      if (newTotalBet > currentBet) {
        didIncreaseBet = true
        // All-in for more than current bet: full raise reopens betting; partial all-in still requires call/fold
        const isFullRaise = newTotalBet >= fullBetLevel + minRaise
        if (isFullRaise) {
          minRaise = Math.max(minRaise, newTotalBet - oldCurrentBet)
          fullBetLevel = newTotalBet
          didReopenBetting = true
        }
        currentBet = newTotalBet
      }
      // If all-in for less than or equal to current bet, it's effectively a call
      events = addEvent(events, 'action', { action: 'allin', amount: allInAmt }, now, action.userId)
      break
    }
  }

  if (didReopenBetting) {
    actedOnFullBet = [action.userId]
  } else if (!actedOnFullBet.includes(action.userId)) {
    actedOnFullBet = [...actedOnFullBet, action.userId]
  }

  // Build new acting queue: any increase to currentBet means every other active
  // player now owes chips and must get a turn in clockwise order.
  if (didIncreaseBet) {
    const updatedPlayers = players
    actingQueue = buildActingQueue(updatedPlayers, getSeatForUser(updatedPlayers, action.userId), action.userId)
  } else {
    // Just shift the queue
    actingQueue = state.actingQueue
  }

  // Remove the current actor from queue (they've acted)
  actingQueue = actingQueue.filter(uid => uid !== action.userId)

  // Check if the only active player left hasn't acted yet, or if betting round ends
  // Filter to players still in the hand who haven't gone all-in
  const activeInHand = players.filter(p => p.status === 'active' || p.status === 'allin')
  const foldedCheck = activeInHand.length <= 1

  let newState: TableState = {
    ...state,
    players,
    currentBet,
    minRaise,
    fullBetLevel,
    actedOnFullBet,
    actingQueue,
    actingUserId: null,
    actingDeadline: null,
    events,
  }

  // A player can become all-in while still present in a pre-built queue.
  // Discard non-actionable entries before deciding whether the round ended.
  actingQueue = actingQueue.filter(uid => players.find(p => p.userId === uid)?.status === 'active')

  // Check: is only 1 player left in hand (everyone else folded)?
  const inHand = players.filter(p => p.status === 'active' || p.status === 'allin')
  if (inHand.length === 1) {
    // Everyone else folded — award pot to last remaining player
    const awarded = awardUncontestedPot(newState, now)
    assertChipConservation(awarded)
    return { ok: true, state: awarded }
  }

  // Check: is the betting round over?
  const nextActorId = actingQueue[0]
  if (!nextActorId) {
    // Betting round over — check if we can skip to showdown
    const activeNotAllin = players.filter(p => p.status === 'active')
    if (activeNotAllin.length <= 1) {
      // All remaining players are all-in (or just one active) — run out the board
      return { ok: true, state: runOutBoard(newState, now) }
    }
    // Normal street advance
    return { ok: true, state: advanceStreet(newState, now) }
  }

  // Advance to next actor
  return {
    ok: true,
    state: {
      ...newState,
      actingQueue: actingQueue.slice(1),
      actingUserId: nextActorId,
      actingDeadline: now + state.turnTimeoutMs,
    },
  }
}

/**
 * Award pot to the last remaining player (everyone else folded).
 */
function awardUncontestedPot(state: TableState, now: number): TableState {
  const winner = state.players.find(p => p.status === 'active' || p.status === 'allin')
  if (!winner) return state

  // Build pots from current state
  const { players: resetPlayers, pots } = finalizeStreetBets(state.players)
  const totalPot = pots.reduce((s, p) => s + p.amount, 0)

  // Never emit seed_reveal on an uncontested (fold-end) hand: revealing the
  // shuffle seed would expose mucked and unshown hole cards.
  let events = addEvent(state.events, 'pot_awarded', {
    amount: totalPot,
    potIndex: 0,
    reason: 'all_other_players_folded',
  }, now, winner.userId)

  // Award all chips to winner
  let players = resetPlayers.map(p =>
    p.userId === winner.userId
      ? { ...p, stack: p.stack + totalPot, totalInvested: 0, currentBet: 0 }
      : { ...p, totalInvested: 0, currentBet: 0 },
  )

  // Check for eliminations
  const busting = players.filter(p => p.stack === 0 && p.status !== 'eliminated')
  const surviving = players.filter(p => p.stack > 0 && p.status !== 'eliminated')
  let finishPlacements = [...state.finishPlacements]

  const totalPlayers = surviving.length + busting.length
  const sortedBusting = sortBustingPlayers(busting)

  for (let i = 0; i < sortedBusting.length; i++) {
    const place = totalPlayers - i
    const p = sortedBusting[i]
    finishPlacements = [...finishPlacements, { userId: p.userId, place }]
    events = addEvent(events, 'player_eliminated', { finishPlace: place }, now, p.userId)
  }

  players = players.map(p => {
    const placed = finishPlacements.find(fp => fp.userId === p.userId && !state.finishPlacements.find(sp => sp.userId === p.userId))
    if (placed && p.stack === 0) {
      return { ...p, status: 'eliminated' as const, finishPlace: placed.place }
    }
    return p
  })

  // Check if game over
  const stillAlive = players.filter(p => p.status !== 'eliminated' && p.stack > 0)
  if (stillAlive.length <= 1) {
    const lastWinner = stillAlive[0]
    if (lastWinner) {
      finishPlacements = [...finishPlacements, { userId: lastWinner.userId, place: 1 }]
      players = players.map(p =>
        p.userId === lastWinner.userId ? { ...p, finishPlace: 1, status: 'eliminated' as const } : p,
      )
      events = addEvent(events, 'player_eliminated', { finishPlace: 1 }, now, lastWinner.userId)
    }
    events = addEvent(events, 'table_finished', { placements: finishPlacements }, now)
    return {
      ...state,
      players,
      pots: [],
      street: 'finished',
      actingUserId: null,
      actingDeadline: null,
      actingQueue: [],
      finishPlacements,
      status: 'finished',
      events,
    }
  }

  const resolved = {
    ...state,
    players,
    pots: [],
    actingUserId: null,
    actingDeadline: null,
    actingQueue: [],
    finishPlacements,
    events,
  }
  return state.showdownTransitionMs > 0
    ? { ...resolved, transition: { kind: 'next_hand', deadline: now + state.showdownTransitionMs } }
    : startNextHand({ ...resolved, transition: null }, now)
}

/**
 * Run out the board when all remaining players are all-in.
 * Deal remaining community cards and go straight to showdown.
 */
function runOutBoard(state: TableState, now: number): TableState {
  const { players, pots } = finalizeStreetBets(state.players)
  let deck = state.deck
  let communityCards = [...state.communityCards]
  let events = state.events

  // Deal remaining streets
  const cardsNeeded = 5 - communityCards.length
  if (cardsNeeded > 0) {
    const { cards, remaining } = deal(deck, cardsNeeded)
    deck = remaining

    // Emit street events as we go
    if (communityCards.length === 0) {
      communityCards = [...communityCards, ...cards.slice(0, 3)]
      events = addEvent(events, 'street_start', { street: 'flop', communityCards: communityCards.slice(0, 3) }, now)
      if (cards.length > 3) {
        communityCards = [...communityCards, cards[3]]
        events = addEvent(events, 'street_start', { street: 'turn', communityCards }, now)
      }
      if (cards.length > 4) {
        communityCards = [...communityCards, cards[4]]
        events = addEvent(events, 'street_start', { street: 'river', communityCards }, now)
      }
    } else if (communityCards.length === 3) {
      communityCards = [...communityCards, cards[0]]
      events = addEvent(events, 'street_start', { street: 'turn', communityCards }, now)
      if (cards.length > 1) {
        communityCards = [...communityCards, cards[1]]
        events = addEvent(events, 'street_start', { street: 'river', communityCards }, now)
      }
    } else if (communityCards.length === 4) {
      communityCards = [...communityCards, cards[0]]
      events = addEvent(events, 'street_start', { street: 'river', communityCards }, now)
    }
  }

  // One street pause per street dealt here (flop, turn, river), so clients
  // can reveal a run-out a street at a time.
  const streetsDealt = ({ 0: 3, 3: 2, 4: 1 } as Record<number, number>)[state.communityCards.length] ?? 0
  const showdownResult = resolveShowdown({
    ...state,
    players,
    pots,
    deck,
    communityCards,
    events,
    street: 'river',
  }, now, streetsDealt * state.streetTransitionMs)
  assertChipConservation(showdownResult)
  return showdownResult
}

// ---------------------------------------------------------------------------
// tick — handle timeouts and blind level advancement
// ---------------------------------------------------------------------------

/** `isAway`: whether a player has no connection to the table. An away player
 * sits out at their first timeout instead of their third. */
export function tick(state: TableState, now: number, isAway?: (userId: string) => boolean): TableState {
  if (state.status === 'finished') return state

  let newState = state

  // A transition is an explicit, server-owned pause. Do this before timeout
  // handling so no action deadline exists until the pause has fully elapsed.
  if (newState.transition && now >= newState.transition.deadline) {
    if (newState.transition.kind === 'next_hand') {
      return startNextHand({ ...newState, transition: null }, now)
    }
    if (newState.transition.kind === 'forced_runout') {
      return runOutBoard({ ...newState, transition: null }, now)
    }

    const queue = newState.actingQueue.filter(uid =>
      newState.players.find(p => p.userId === uid)?.status === 'active',
    )
    const actingUserId = queue[0] ?? null
    newState = {
      ...newState,
      actingQueue: queue.slice(1),
      actingUserId,
      actingDeadline: actingUserId ? now + newState.turnTimeoutMs : null,
      transition: null,
    }
  }

  // Advance blind level if needed
  const currentLevel = newState.blindStructure[newState.blindLevel]
  if (currentLevel && now - newState.levelStartedAt >= currentLevel.durationMs) {
    const nextLevel = Math.min(newState.blindLevel + 1, newState.blindStructure.length - 1)
    if (nextLevel !== newState.blindLevel) {
      newState = {
        ...newState,
        blindLevel: nextLevel,
        levelStartedAt: now,
        minRaise: newState.blindStructure[nextLevel].bigBlind,
      }
    }
  }

  // Repair snapshots created before queue normalization: an all-in or folded
  // player cannot take a timeout action, so leaving them as actor deadlocks
  // the hand. This also makes recovery resilient to a stale queued actor.
  if (newState.actingUserId !== null) {
    const actor = newState.players.find(p => p.userId === newState.actingUserId)
    if (actor?.status !== 'active') {
      const queue = newState.actingQueue.filter(uid =>
        newState.players.find(p => p.userId === uid)?.status === 'active',
      )
      if (queue.length > 0) {
        newState = {
          ...newState,
          actingQueue: queue.slice(1),
          actingUserId: queue[0]!,
          actingDeadline: now + newState.turnTimeoutMs,
        }
      } else {
        const activeNotAllin = newState.players.filter(p => p.status === 'active')
        newState = activeNotAllin.length <= 1
          ? runOutBoard(newState, now)
          : advanceStreet(newState, now)
      }
    }
  }

  // Handle turn timeout. A sitting-out player doesn't get the clock at all.
  const actor = newState.players.find(p => p.userId === newState.actingUserId)
  if (
    newState.actingDeadline !== null &&
    actor?.status === 'active' &&
    (now >= newState.actingDeadline || isSittingOut(actor))
  ) {
    const callAmount = newState.currentBet - actor.currentBet
    const timeoutAction: PlayerAction = { userId: actor.userId, action: callAmount > 0 ? 'fold' : 'check' }
    const result = applyTurn(newState, timeoutAction, now, isSittingOut(actor) ? 'sitting_out' : 'timeout')
    if (result.ok) {
      const missed = isAway?.(actor.userId) ? SIT_OUT_AFTER : (actor.missedTurns ?? 0) + 1
      newState = setMissedTurns(result.state, actor.userId, Math.max(missed, (actor.missedTurns ?? 0) + 1))
    }
  }

  return trackAlone(newState, now)
}

/** End the table between hands, ranking the remaining players by chips
 * (ties: lower seat first). Used when everyone left is sitting out, or when
 * only `winnerId` is still here: they come first. */
function finishByChips(state: TableState, now: number, winnerId?: string): TableState {
  const alive = state.players
    .filter(p => p.status !== 'eliminated' && p.stack > 0)
    .sort((a, b) => Number(b.userId === winnerId) - Number(a.userId === winnerId) || b.stack - a.stack || a.seatIndex - b.seatIndex)
  const reason = winnerId ? 'last_player' : 'everyone_away'
  let events = state.events
  const placed = alive.map((p, i) => ({ userId: p.userId, place: i + 1 }))
  for (const { userId, place } of [...placed].reverse()) {
    events = addEvent(events, 'player_eliminated', { finishPlace: place, reason }, now, userId)
  }
  const finishPlacements = [...state.finishPlacements, ...[...placed].reverse()]
  events = addEvent(events, 'table_finished', { placements: finishPlacements, reason }, now)
  return {
    ...state,
    players: state.players.map(p => {
      const place = placed.find(x => x.userId === p.userId)
      return place ? { ...p, status: 'eliminated' as const, finishPlace: place.place } : p
    }),
    pots: [],
    street: 'finished',
    actingUserId: null,
    actingDeadline: null,
    actingQueue: [],
    finishPlacements,
    status: 'finished',
    events,
  }
}

// ---------------------------------------------------------------------------
// Serialize / Deserialize
// ---------------------------------------------------------------------------

// SECURITY: Serializes FULL state including shuffle seed and undealt deck.
// This is for server-side persistence only. Clients receive getViewFor() output
// which strips all secrets. Never send toJSON() output to a client.
export function toJSON(state: TableState): string {
  return JSON.stringify(state)
}

export function fromJSON(json: string): TableState {
  const state = JSON.parse(json) as Partial<TableState>

  if (!Array.isArray(state.players)) throw new Error('Invalid state: players must be an array')
  for (const p of state.players) {
    if (typeof p.stack !== 'number' || p.stack < 0 || !Number.isFinite(p.stack)) {
      throw new Error(`Invalid player stack: ${p.stack}`)
    }
  }

  // Snapshots from before transition phases are valid and resume immediately.
  const result = {
    ...state,
    streetTransitionMs: state.streetTransitionMs ?? 0,
    showdownTransitionMs: state.showdownTransitionMs ?? 0,
    transition: state.transition ?? null,
  } as TableState

  // Backwards compatibility: old snapshots may lack initialChipTotal.
  if (!result.initialChipTotal) {
    result.initialChipTotal = result.players.reduce((sum, p) => sum + p.stack + p.totalInvested, 0)
  }

  return result
}
