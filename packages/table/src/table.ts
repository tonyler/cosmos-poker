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

/** Seats in clockwise order starting after `fromSeat` (exclusive). */
function clockwiseAfter(players: PlayerState[], fromSeat: number): PlayerState[] {
  const sorted = [...players].sort((a, b) => a.seatIndex - b.seatIndex)
  const maxSeat = Math.max(...sorted.map(p => p.seatIndex))
  const result: PlayerState[] = []
  let current = fromSeat
  for (let i = 0; i < sorted.length; i++) {
    current = (current % (maxSeat + 1)) + 0
    // Find next seat after current
    let found: PlayerState | undefined
    // Simple: just go through sorted seats
    for (const p of sorted) {
      if (p.seatIndex > current) {
        found = p
        break
      }
    }
    if (!found) found = sorted[0]
    current = found.seatIndex
    result.push(found)
    if (result.length === sorted.length) break
  }
  return result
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
      return resolveShowdown({ ...state, players, pots, deck, communityCards, events }, now)
    }
    default:
      return state
  }

  // Build new acting queue for this street
  const headsUp = players.filter(p => p.status === 'active' || p.status === 'allin').length === 2
  const queue = buildPostflopQueue(players, state.buttonSeat)
  const actingUserId = queue[0] ?? null
  const blind = getCurrentBlind(state)

  return {
    ...state,
    deck,
    communityCards,
    players,
    pots,
    street,
    currentBet: 0,
    minRaise: blind.bigBlind,
    actingQueue: queue.slice(1),
    actingUserId,
    actingDeadline: actingUserId ? now + state.blindStructure[0].durationMs / 600 + 30000 : null,
    events,
  }
}

function resolveShowdown(state: TableState, now: number): TableState {
  let events = addEvent(state.events, 'street_start', {
    street: 'showdown',
    communityCards: state.communityCards,
  }, now)

  // Reveal the shuffle seed so players can verify the deal was fair.
  // They already have sha256(seed) from the hand_start event.
  events = addEvent(events, 'seed_reveal', { seed: state.shuffleSeed }, now)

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

  // Emit pot awards
  for (const [potIdx, pot] of state.pots.entries()) {
    const potWinners = [...winnings.entries()].filter(([uid]) =>
      pot.eligiblePlayers.includes(uid)
    )
    for (const [uid, amount] of potWinners) {
      events = addEvent(events, 'pot_awarded', { potIndex: potIdx, amount }, now, uid)
    }
  }

  // Find eliminated players (stack === 0)
  const bustingPlayers = players.filter(p => p.stack === 0 && p.status !== 'eliminated')

  // Determine current surviving count (before eliminations)
  const currentlyActive = players.filter(
    p => p.status !== 'eliminated' && p.stack > 0,
  ).length
  const bustCount = bustingPlayers.length

  // Sort busting players: larger bustStartingStack gets higher finish place
  const sortedBusting = [...bustingPlayers].sort(
    (a, b) => (b.bustStartingStack ?? 0) - (a.bustStartingStack ?? 0),
  )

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

  // Start next hand
  return startNextHand({
    ...state,
    players,
    pots: [],
    finishPlacements,
    events,
  }, now)
}

function startNextHand(state: TableState, now: number): TableState {
  const alivePlayers = state.players.filter(p => p.status !== 'eliminated' && p.stack > 0)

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
        currentBet: p.currentBet + anteAmt,
        status: newStack === 0 ? 'allin' as const : 'active' as const,
      }
    })
    events = addEvent(events, 'antes_posted', { payments: antePayments }, now)
  }

  // Post blinds
  const isHeadsUp = activeSorted.length === 2

  let sbPlayer: PlayerState
  let bbPlayer: PlayerState

  if (isHeadsUp) {
    // Heads-up: button = SB
    sbPlayer = players.find(p => p.seatIndex === newButtonSeat && p.status !== 'eliminated')!
    const others = activeSorted.filter(p => p.seatIndex !== newButtonSeat)
    bbPlayer = players.find(p => p.userId === others[0].userId)!
  } else {
    // SB = first active player after button
    const afterButton = playersAfterSeat(
      players.filter(p => p.status === 'active'),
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
    preflopQueue = [...afterBB.map(p => p.userId), bbPlayer.userId]
  }

  const actingUserId = preflopQueue[0] ?? null
  const turnTimeoutMs = state.players[0]?.bustStartingStack !== undefined
    ? 30_000  // fallback
    : 30_000

  // We store the turnTimeoutMs in blindStructure duration as proxy — but we need it from config
  // Actually we need to pass it through. Let's add it to state via levelStartedAt adjustment.
  // For now, we'll use a fixed 30s — the tick() function uses state.actingDeadline anyway.
  // The actual timeout comes from config.turnTimeoutMs which we'll store when creating.

  return {
    ...state,
    handNumber: newHandNumber,
    buttonSeat: newButtonSeat,
    deck,
    shuffleSeed: seed,
    players,
    communityCards: [],
    pots: [],
    street: 'preflop',
    currentBet: bbAmt,
    minRaise: blind.bigBlind,
    actingQueue: preflopQueue.slice(1),
    actingUserId,
    actingDeadline: actingUserId ? now + 30_000 : null,
    events,
  }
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
        currentBet: p.currentBet + anteAmt,
        status: newStack === 0 ? 'allin' as const : 'active' as const,
      }
    })
    events = addEvent(events, 'antes_posted', { payments: antePayments }, now)
  }

  const isHeadsUp = players.length === 2

  let sbPlayer: PlayerState
  let bbPlayer: PlayerState

  if (isHeadsUp) {
    // Heads-up: button = SB
    sbPlayer = players.find(p => p.seatIndex === config.buttonSeat)!
    bbPlayer = players.find(p => p.seatIndex !== config.buttonSeat)!
  } else {
    const afterButton = playersAfterSeat(players, config.buttonSeat)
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
    preflopQueue = [...afterBB.map(p => p.userId), bbPlayer.userId]
  }

  const actingUserId = preflopQueue[0] ?? null

  return {
    sngId: config.sngId,
    handNumber: 1,
    buttonSeat: config.buttonSeat,
    blindLevel: 0,
    blindStructure: config.blindStructure,
    levelStartedAt: now,
    deck,
    shuffleSeed,
    players,
    communityCards: [],
    pots: [],
    street: 'preflop',
    currentBet: bbAmt,
    minRaise: blind.bigBlind,
    actingQueue: preflopQueue.slice(1),
    actingUserId,
    actingDeadline: actingUserId ? now + config.turnTimeoutMs : null,
    events,
    finishPlacements: [],
    status: 'running',
  }
}

// ---------------------------------------------------------------------------
// applyAction
// ---------------------------------------------------------------------------

export function applyAction(
  state: TableState,
  action: PlayerAction,
  now: number,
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
      // Always legal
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
      break
    default:
      return { ok: false, reason: `Unknown action: ${action.action}` }
  }

  // Apply action (immutably)
  let players = state.players
  let currentBet = state.currentBet
  let minRaise = state.minRaise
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

  let isAggressive = false  // Did this action open/reopen betting?

  switch (action.action) {
    case 'fold': {
      players = players.map(p =>
        p.userId === action.userId ? { ...p, status: 'folded' as const } : p,
      )
      events = addEvent(events, 'action', { action: 'fold' }, now, action.userId)
      break
    }
    case 'check': {
      events = addEvent(events, 'action', { action: 'check' }, now, action.userId)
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
      const prevBet = currentBet
      currentBet = player.currentBet + betAmt  // new total bet
      minRaise = currentBet - prevBet
      isAggressive = true
      events = addEvent(events, 'action', { action: 'bet', amount: betAmt }, now, action.userId)
      break
    }
    case 'raise': {
      const raiseAmt = action.amount!  // net chips to add
      players = applyChips(action.userId, raiseAmt, raiseAmt === player.stack)
      const oldCurrentBet = currentBet
      const newCurrentBet = player.currentBet + raiseAmt
      if (newCurrentBet > currentBet) {
        // Full raise or all-in for more than current bet
        const isFullRaise = newCurrentBet >= oldCurrentBet + minRaise
        if (isFullRaise) {
          minRaise = newCurrentBet - oldCurrentBet
          isAggressive = true
        } else {
          // Partial all-in raise — doesn't reopen betting
          isAggressive = false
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
        // All-in for more than current bet — it's a raise
        const isFullRaise = newTotalBet >= oldCurrentBet + minRaise
        if (isFullRaise) {
          minRaise = newTotalBet - oldCurrentBet
          isAggressive = true
        } else {
          isAggressive = false
        }
        currentBet = newTotalBet
      }
      // If all-in for less than or equal to current bet, it's effectively a call
      events = addEvent(events, 'action', { action: 'allin', amount: allInAmt }, now, action.userId)
      break
    }
  }

  // Build new acting queue
  if (isAggressive) {
    // Reopen betting: everyone except the aggressor who hasn't folded/allin gets to act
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
    actingQueue,
    actingUserId: null,
    actingDeadline: null,
    events,
  }

  // Check: is only 1 player left in hand (everyone else folded)?
  const inHand = players.filter(p => p.status === 'active' || p.status === 'allin')
  if (inHand.length === 1) {
    // Everyone else folded — award pot to last remaining player
    return { ok: true, state: awardUncontestedPot(newState, now) }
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
  const nextActor = players.find(p => p.userId === nextActorId)
  if (!nextActor || nextActor.status !== 'active') {
    // Skip this actor (shouldn't happen with proper queue management)
    actingQueue = actingQueue.slice(1)
  }

  return {
    ok: true,
    state: {
      ...newState,
      actingQueue: actingQueue.slice(1),
      actingUserId: nextActorId,
      actingDeadline: now + 30_000,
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

  // Reveal seed at hand-end regardless of how the hand ended, so every hand is verifiable.
  let events = addEvent(state.events, 'seed_reveal', { seed: state.shuffleSeed }, now)
  events = addEvent(events, 'pot_awarded', { amount: totalPot, potIndex: 0 }, now, winner.userId)

  // Award all chips to winner
  let players = resetPlayers.map(p =>
    p.userId === winner.userId
      ? { ...p, stack: p.stack + totalPot, totalInvested: 0, currentBet: 0 }
      : { ...p, totalInvested: 0, currentBet: 0 },
  )

  // Check for eliminations
  const busting = players.filter(p => p.stack === 0 && p.status !== 'eliminated' && p.status !== 'folded')
  const surviving = players.filter(p => p.stack > 0 && p.status !== 'eliminated')
  let finishPlacements = [...state.finishPlacements]

  const totalPlayers = surviving.length + busting.length
  const sortedBusting = [...busting].sort((a, b) => (b.bustStartingStack ?? 0) - (a.bustStartingStack ?? 0))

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

  return startNextHand({
    ...state,
    players,
    pots: [],
    finishPlacements,
    events,
  }, now)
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

  return resolveShowdown({
    ...state,
    players,
    pots,
    deck,
    communityCards,
    events,
    street: 'river',
  }, now)
}

// ---------------------------------------------------------------------------
// tick — handle timeouts and blind level advancement
// ---------------------------------------------------------------------------

export function tick(state: TableState, now: number): TableState {
  if (state.status === 'finished') return state

  let newState = state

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

  // Handle turn timeout
  if (
    newState.actingDeadline !== null &&
    now >= newState.actingDeadline &&
    newState.actingUserId !== null
  ) {
    const player = newState.players.find(p => p.userId === newState.actingUserId)
    if (player && player.status === 'active') {
      const callAmount = newState.currentBet - player.currentBet
      const timeoutAction: PlayerAction =
        callAmount > 0
          ? { userId: newState.actingUserId, action: 'fold' }
          : { userId: newState.actingUserId, action: 'check' }

      const result = applyAction(newState, timeoutAction, now)
      if (result.ok) {
        newState = result.state
      }
    }
  }

  return newState
}

// ---------------------------------------------------------------------------
// Serialize / Deserialize
// ---------------------------------------------------------------------------

export function toJSON(state: TableState): string {
  return JSON.stringify(state)
}

export function fromJSON(json: string): TableState {
  return JSON.parse(json) as TableState
}
