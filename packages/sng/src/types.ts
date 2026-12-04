export interface SngTemplate {
  id: string
  name: string
  buyin_uatom: bigint
  fee_uatom: bigint
  max_players: number
  starting_chips: number
  blind_structure: BlindLevelSpec[]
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
  status: 'registering' | 'starting' | 'running' | 'finished' | 'cancelled' | 'needs_review'
  prize_pool_uatom: bigint
  allow_bots: boolean
  /** Set for a tournament: registration stays open until this time. */
  starts_at: Date | null
  /** Set for a tournament table: the tournament it belongs to, and its round (1-based). */
  parent_id: string | null
  round: number | null
  created_at: Date
  started_at: Date | null
  finished_at: Date | null
  cancelled_at: Date | null
  escrow_contract: string | null
  contract_settled: boolean
}

export interface SngRegistration {
  id: string
  sng_id: string
  user_id: string
  seat_index: number | null
  registered_at: Date
  unregistered_at: Date | null
  finish_place: number | null
  payout_uatom: bigint | null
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
