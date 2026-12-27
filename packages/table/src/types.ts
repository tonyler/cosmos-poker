export type Card = string  // pokersolver format: 'Ah', '2c', 'Ts', 'Kd'
export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'finished'
export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
export type PlayerStatus = 'active' | 'folded' | 'allin' | 'eliminated'

export interface BlindLevel {
  level: number
  smallBlind: number
  bigBlind: number
  ante: number
  durationMs: number
}

export interface TableConfig {
  sngId: string
  seats: { seatIndex: number; userId: string; startingChips: number }[]
  blindStructure: BlindLevel[]
  buttonSeat: number
  turnTimeoutMs: number
  /** Pause after community cards are revealed, before the next player can act. */
  streetTransitionMs?: number
  /** Pause after a pot is awarded, before the next hand can begin. */
  showdownTransitionMs?: number
}

export interface PlayerState {
  userId: string
  seatIndex: number
  stack: number
  holeCards: Card[]
  status: PlayerStatus
  currentBet: number    // chips put in on this street (not yet in a pot)
  totalInvested: number // chips put in this entire hand
  finishPlace?: number
  bustStartingStack?: number  // for ordering simultaneous busts
  /** Turns in a row this player let time run out. At SIT_OUT_AFTER they sit out. */
  missedTurns?: number
}

export interface Pot {
  amount: number
  eligiblePlayers: string[]
}

export interface GameEvent {
  seq: number
  type: string
  userId?: string
  payload: Record<string, unknown>
  at: number
}

export interface TableState {
  sngId: string
  handNumber: number
  buttonSeat: number
  blindLevel: number
  blindStructure: BlindLevel[]
  levelStartedAt: number
  turnTimeoutMs: number
  streetTransitionMs: number
  showdownTransitionMs: number

  deck: Card[]      // NEVER expose to clients
  shuffleSeed: string  // NEVER expose to clients

  players: PlayerState[]
  communityCards: Card[]
  pots: Pot[]

  street: Street
  actingUserId: string | null
  actingDeadline: number | null
  /** Server-owned non-action phase. No player timer runs while this is set. */
  transition: { kind: 'street' | 'next_hand' | 'forced_runout'; deadline: number } | null

  currentBet: number
  minRaise: number
  /** Highest bet level established by a full bet/raise on this street (used to detect partial all-in raises). */
  fullBetLevel?: number
  /** Players who have already acted since the last full bet/raise on this street (cannot re-raise a partial all-in). */
  actedOnFullBet?: string[]
  actingQueue: string[]  // ordered userIds yet to act this betting round

  events: GameEvent[]

  initialChipTotal: number

  finishPlacements: { userId: string; place: number }[]
  status: 'running' | 'finished'
  /** Since when one player is the only one not sitting out (null otherwise). */
  aloneSince?: number | null
}

export interface PlayerAction {
  userId: string
  action: ActionType
  amount?: number
}

export type ActionResult =
  | { ok: true; state: TableState }
  | { ok: false; reason: string }

export interface LegalAction {
  action: ActionType
  minAmount?: number
  maxAmount?: number
}

export interface ClientPlayerView {
  userId: string
  seatIndex: number
  stack: number
  currentBet: number
  status: PlayerStatus
  isActing: boolean
  finishPlace?: number
  role: 'btn' | 'sb' | 'bb' | null
  lastAction: { type: ActionType; amount?: number } | null  // current-street last action
}

export interface RevealedHand {
  userId: string
  cards: Card[]
  handName: string  // e.g. "Full House, Aces over Kings"
  bestFive: Card[]  // the five cards that make the hand
}

export interface ClientView {
  sngId: string
  handNumber: number
  myUserId: string
  myHoleCards: Card[]
  myHandName?: string
  communityCards: Card[]
  players: ClientPlayerView[]
  pots: Pot[]
  /** Every chip committed during this hand, including dead antes. */
  potTotal: number
  currentBet: number
  actingUserId: string | null
  actingDeadline: number | null
  transitionEndsAt: number | null
  street: Street
  legalActions: LegalAction[]
  /** I missed too many turns: my turns are played instantly (check or fold) until I'm back. */
  sittingOut: boolean
  minRaise: number
  blindLevel: BlindLevel
  buttonSeat: number
  levelEndsAt: number    // unix ms when current blind level expires
  turnTimeoutMs: number  // original turn duration for timer ring max
  status: 'running' | 'finished'
  finishPlacements: { userId: string; place: number }[]
  /** Present only after the current hand has been awarded and before the next hand. */
  roundAwards?: { userId: string; amount: number; handName?: string; reason?: string }[]
  revealedHands?: RevealedHand[]
}
