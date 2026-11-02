export interface SngTemplate {
  id: string
  name: string
  buyin_uatom: bigint
  fee_uatom: bigint
  max_players: number
  max_per_table: number
  starting_chips: number
  blind_structure: BlindLevelSpec[]
  payout_structure: PayoutSpec[]
  active: boolean
  created_at: Date
}

export interface BlindLevelSpec {
  level: number
  smallBlind: number
  bigBlind: number
  ante: number
  durationMs: number
}

export interface PayoutSpec {
  place: number
  pctBps: number  // basis points out of 10000
}

export interface Sng {
  id: string
  template_id: string
  status: 'registering' | 'checkin' | 'starting' | 'running' | 'finished' | 'cancelled' | 'needs_review'
  tournament_type: 'sng' | 'event' | 'phase'
  prize_pool_uatom: bigint
  allow_bots: boolean
  current_blind_level: number
  blind_level_started_at: Date | null
  created_at: Date
  started_at: Date | null
  finished_at: Date | null
  cancelled_at: Date | null
  organizer_user_id?: string | null
  scheduled_start_at?: Date | null
  checkin_opens_at?: Date | null
  checkin_closes_at?: Date | null
  registration_closes_at?: Date | null
  /** Immutable JSON rules snapshot for event tournaments. */
  tournament_format?: TournamentFormat | null
  parent_tournament_id?: string | null
  phase_index?: number | null
}

export interface TournamentFormat {
  version: 1
  table: { maxPlayers: number }
  phases: Array<{ maxPlayersPerTable: number; advanceCount: number; breakAfterMs: number }>
  payouts: PayoutSpec[]
}

export interface SngRegistration {
  id: string
  sng_id: string
  user_id: string
  seat_index: number | null
  tournament_table_id: string | null
  registered_at: Date
  unregistered_at: Date | null
  finish_place: number | null
  payout_uatom: bigint | null
  checked_in_at?: Date | null
}

export interface TournamentPhaseSpec {
  maxPlayersPerTable: number // 2–6, matching the supported table engine
  advanceCount: number
  /** Optional absolute start. If omitted, the previous phase's break controls it. */
  startsAt?: Date | null
  /** Pause after this phase completes before the following phase may start. */
  breakAfterMs?: number
}

export interface TournamentPhase extends TournamentPhaseSpec {
  id: string
  tournamentId: string
  phaseIndex: number
  status: 'waiting' | 'running' | 'completed'
}

export interface TournamentTable {
  id: string
  sng_id: string
  table_index: number
  status: 'active' | 'merged' | 'finished'
  created_at: Date
  merged_at: Date | null
}

export interface TournamentElimination {
  id: string
  sng_id: string
  user_id: string
  table_id: string | null
  eliminated_at: Date
  finish_place: number | null
}

export interface TournamentTransfer {
  id: string
  sng_id: string
  user_id: string
  from_table_id: string
  to_table_id: string
  chips: number
  requested_at: Date
  removed_at: Date | null
  added_at: Date | null
}

export interface SngDetail extends Sng {
  template: SngTemplate
  registrations: SngRegistration[]
  registrant_count: number
}

export class SngError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = 'SngError'
  }
}

// ── Standard MTT payout structures ───────────────────────────────────────────
// All pctBps values sum to 10000. Place numbering is 1-based (1 = winner).

/** 12-player MTT: top 2 paid (65/35). */
export const MTT_PAYOUTS_12: PayoutSpec[] = [
  { place: 1, pctBps: 6500 },
  { place: 2, pctBps: 3500 },
]

/** 18-player MTT: top 4 paid (50/30/12/8). */
export const MTT_PAYOUTS_18: PayoutSpec[] = [
  { place: 1, pctBps: 5000 },
  { place: 2, pctBps: 3000 },
  { place: 3, pctBps: 1200 },
  { place: 4, pctBps: 800 },
]

/** 30-player MTT: top 5 paid (40/25/17/11/7). */
export const MTT_PAYOUTS_30: PayoutSpec[] = [
  { place: 1, pctBps: 4000 },
  { place: 2, pctBps: 2500 },
  { place: 3, pctBps: 1700 },
  { place: 4, pctBps: 1100 },
  { place: 5, pctBps: 700 },
]

/** 60-player MTT: top 7 paid (38/22/15/10/7/5/3). */
export const MTT_PAYOUTS_60: PayoutSpec[] = [
  { place: 1, pctBps: 3800 },
  { place: 2, pctBps: 2200 },
  { place: 3, pctBps: 1500 },
  { place: 4, pctBps: 1000 },
  { place: 5, pctBps: 700 },
  { place: 6, pctBps: 500 },
  { place: 7, pctBps: 300 },
]
