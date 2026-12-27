export type Card = string  // 'Ah', 'Td'
export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'finished'
export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
export type PlayerStatus = 'active' | 'folded' | 'allin' | 'eliminated'

export interface LegalAction {
  action: ActionType
  minAmount?: number
  maxAmount?: number
}

export interface BlindLevel {
  level: number
  smallBlind: number
  bigBlind: number
  ante: number
  durationMs: number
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
  lastAction: { type: ActionType; amount?: number } | null
}

export interface RevealedHand {
  userId: string
  cards: Card[]
  handName: string
  bestFive: Card[]
}

export interface ClientView {
  sngId: string
  handNumber: number
  myUserId: string
  myHoleCards: Card[]
  myHandName?: string
  communityCards: Card[]
  players: ClientPlayerView[]
  pots: { amount: number; eligiblePlayers: string[] }[]
  potTotal: number
  currentBet: number
  actingUserId: string | null
  actingDeadline: number | null
  transitionEndsAt: number | null
  street: Street
  legalActions: LegalAction[]
  /** My turns are being played for me (check or fold) until I'm back. */
  sittingOut?: boolean
  minRaise: number
  blindLevel: BlindLevel
  buttonSeat: number
  levelEndsAt: number
  turnTimeoutMs: number
  status: 'running' | 'finished'
  finishPlacements: { userId: string; place: number }[]
  roundAwards?: { userId: string; amount: number; handName?: string; reason?: string }[]
  revealedHands?: RevealedHand[]
}

export interface SngInfo {
  id: string
  buyIn: string
  fee: string
  prize_pool_uatom?: string
  botsEnabled?: boolean
  maxPlayers: number
  registeredCount: number
  status: 'open' | 'starting' | 'running' | 'finished' | 'cancelled' | 'needs_review'
  myRegistered?: boolean
  myFinishPlace?: number | null
  myPayoutUatom?: string
  /** Each player's recorded payout (uatom), once the game is finished. */
  payoutsUatom?: Record<string, string> | null
  payouts?: { place: number; amountUatom: string }[]
  /** Present when a paid registration needs an on-chain deposit to complete. */
  joinRequest?: { joinCode: string; amountUatom: string; depositAddress: string; expiresAt: string; memo: string } | null
}

export interface JoinRequestResponse {
  pending?: true
  joinCode: string
  amountUatom: string
  depositAddress: string
  memo: string
  expiresAt: string
}

export interface MeResponse {
  id: string
  telegramId: string | null
  walletAddress?: string | null
  firstName: string
  username?: string
  /** User-chosen display name; overrides firstName/username in the UI when set. */
  displayName?: string | null
  /** User-uploaded avatar: data:image/ data-URL or https:// URL. */
  customPhoto?: string | null
  isAdmin: boolean
  activeGameId: string | null
  activeChessMatchId?: string | null
}

export interface WithdrawalRow {
  id: string
  amountUatom: string
  feeUatom: string
  netUatom: string
  toAddress: string
  status: string
  txhash?: string
  failureReason?: string | null
  createdAt: string
}

export interface LedgerEntry {
  id: string
  type: string
  label: string
  amountUatom: string
  createdAt: string
}

export interface GameHistoryItem {
  id: string
  registeredAt: string
  finishedAt: string | null
  status: string
  buyInUatom: string
  feeUatom: string
  finishPlace: number | null
  payoutUatom: string | null
}

export type Screen = 'lobby' | 'connect' | 'waiting' | 'table' | 'result' | 'history' | 'settings' | 'hand-history' | 'chess-waiting' | 'chess' | 'chess-result' | `game:${string}`

export interface HandHistoryEvent {
  seq: number
  type: string
  userId?: string
  payload: Record<string, unknown>
  at: number
}

export interface HandHistoryResponse {
  tableId: string
  sngId: string
  placements: { userId: string; place: number }[]
  events: HandHistoryEvent[]
}
export type WsStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting'

export interface WsEvent {
  seq: number
  type: string
  userId?: string
  payload: Record<string, unknown>
  at: number
}

export type ServerMsg =
  | { type: 'state'; tableId: string; seq: number; view: ClientView }
  | { type: 'event'; tableId: string; seq: number; event: WsEvent }
  | { type: 'rejected'; reason: string }
  | { type: 'room_unavailable'; tableId: string; reason: 'not_found' | 'not_seated' }
  | { type: 'cancelled'; tableId: string }
  | { type: 'finished'; tableId: string; placements: { userId: string; place: number }[] }
  | { type: 'chess_state'; matchId: string; seq: number; view: import('./types/chess.js').ChessClientView }
  | { type: 'chess_cancelled'; matchId: string }
  | { type: 'vote_end_proposed'; tableId: string; proposerId: string; payoutPreview: { userId: string; chips: number; payoutUatom: string }[] }
  | { type: 'vote_end_resolved'; tableId: string; accepted: boolean; declinedBy?: string }
  | { type: 'pong' }

export type ClientMsg =
  | { type: 'auth'; token: string }
  | { type: 'action'; tableId: string; action: ActionType; amount?: number; seq: number }
  | { type: 'chess_move'; matchId: string; uci: string; seq: number }
  | { type: 'chess_resign'; matchId: string }
  | { type: 'chess_draw_offer'; matchId: string }
  | { type: 'chess_draw_response'; matchId: string; accept: boolean }
  | { type: 'ping' }
