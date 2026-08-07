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
  bustHandNumber?: number
  bustStartingStack?: number  // for ordering simultaneous busts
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

  deck: Card[]      // NEVER expose to clients
  shuffleSeed: string  // NEVER expose to clients

  players: PlayerState[]
  communityCards: Card[]
  pots: Pot[]

  street: Street
  actingUserId: string | null
  actingDeadline: number | null

  currentBet: number
  minRaise: number
  actingQueue: string[]  // ordered userIds yet to act this betting round

  events: GameEvent[]

  finishPlacements: { userId: string; place: number }[]
  status: 'running' | 'finished'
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
}

export interface ClientView {
  sngId: string
  handNumber: number
  myUserId: string
  myHoleCards: Card[]
  communityCards: Card[]
  players: ClientPlayerView[]
  pots: Pot[]
  currentBet: number
  actingUserId: string | null
  actingDeadline: number | null
  street: Street
  legalActions: LegalAction[]
  minRaise: number
  blindLevel: BlindLevel
  status: 'running' | 'finished'
  finishPlacements: { userId: string; place: number }[]
  revealedHands?: { userId: string; cards: Card[] }[]
}
