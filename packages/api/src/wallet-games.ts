import type { Pool, PoolClient } from 'pg'
import { assertWalletGame, type WalletGame } from '@poker/ledger'
import * as sng from '@poker/sng'
import * as chess from '@poker/chess-match'

/** Normalized locked game metadata required by the wallet escrow core. */
export interface EscrowGameRow {
  creator: string
  amount: bigint | string
  seats: number
  open: boolean
}

/**
 * Pluggable game adapter for the wallet escrow core.
 * Adding a new board game with on-chain wagers only requires implementing this
 * interface and registering it here — escrow accounting, receipt verification,
 * feegrant sponsorship, and payout signing remain completely unchanged.
 */
export interface EscrowGameModule {
  /** Unique game identifier (matches wallet_tickets.game_type & frontend GameModule.id). */
  readonly id: WalletGame
  /** Optional legacy FK column on wallet_tickets ('sng_id' | 'chess_id'). Omit for new games. */
  readonly legacyTicketColumn?: 'sng_id' | 'chess_id'
  /** Lock and return the open wallet-escrow game row inside a SERIALIZABLE transaction. */
  lockGame(db: PoolClient, id: string): Promise<EscrowGameRow | undefined>
  /** Return a conflict reason if the user already has another active game of this type. */
  activeConflict(db: PoolClient, userId: string, exceptGameId: string): Promise<string | null>
  /** Called inside the receipt ingestion transaction after the player's ticket becomes 'held'. */
  onSeatFunded(db: PoolClient, id: string, userId: string, row: EscrowGameRow): Promise<void>
  /** Cancel an open game if it has no remaining pending/held tickets. */
  cancelUnfunded(db: PoolClient, id: string): Promise<void>
  /** List open wallet-escrow game IDs older than 15 minutes for orphan cleanup. */
  listStaleOpenIds(pool: Pool): Promise<string[]>
}

export class EscrowGameRegistry {
  private readonly modules = new Map<WalletGame, EscrowGameModule>()

  constructor(initial: readonly EscrowGameModule[] = []) {
    for (const mod of initial) this.register(mod)
  }

  register(mod: EscrowGameModule): void {
    assertWalletGame(mod.id)
    if (this.modules.has(mod.id)) {
      throw new Error(`Escrow game already registered: ${mod.id}`)
    }
    this.modules.set(mod.id, mod)
  }

  unregister(id: WalletGame): boolean {
    return this.modules.delete(id)
  }

  get(id: WalletGame): EscrowGameModule | undefined {
    return this.modules.get(id)
  }

  require(id: WalletGame): EscrowGameModule {
    const mod = this.modules.get(id)
    if (!mod) throw new Error(`Unknown wallet escrow game: ${id}`)
    return mod
  }

  list(): readonly EscrowGameModule[] {
    return [...this.modules.values()]
  }
}

export const pokerEscrowGame: EscrowGameModule = {
  id: 'poker',
  legacyTicketColumn: 'sng_id',
  async lockGame(db, id) {
    const { rows } = await db.query<EscrowGameRow>(
      `SELECT s.wallet_creator AS creator, t.buyin_uatom AS amount, t.max_players AS seats,
              (s.status = 'registering' AND t.fee_uatom = 0) AS open
       FROM sngs s JOIN sng_templates t ON t.id = s.template_id
       WHERE s.id = $1 AND s.wallet_creator IS NOT NULL FOR UPDATE OF s`,
      [id],
    )
    return rows[0]
  },
  activeConflict(db, userId, exceptGameId) {
    return sng.activeConflict(db, userId, exceptGameId)
  },
  async onSeatFunded(db, id, userId) {
    await sng.registerInTx(db, id, userId)
  },
  async cancelUnfunded(db, id) {
    await db.query(
      `UPDATE sngs SET status = 'cancelled', cancelled_at = now()
       WHERE id = $1
         AND NOT EXISTS (
           SELECT 1 FROM wallet_tickets
           WHERE game_type = 'poker' AND game_id = $1 AND status IN ('pending', 'held')
         )`,
      [id],
    )
  },
  async listStaleOpenIds(pool) {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM sngs
       WHERE wallet_creator IS NOT NULL AND status = 'registering'
         AND created_at < now() - interval '15 minutes'`,
    )
    return rows.map((r) => r.id)
  },
}

export const chessEscrowGame: EscrowGameModule = {
  id: 'chess',
  legacyTicketColumn: 'chess_id',
  async lockGame(db, id) {
    const { rows } = await db.query<EscrowGameRow>(
      `SELECT creator_id AS creator, buyin_uatom AS amount, 2 AS seats, status = 'open' AS open
       FROM chess_matches WHERE id = $1 AND wallet_escrow FOR UPDATE`,
      [id],
    )
    return rows[0]
  },
  activeConflict(db, userId, exceptGameId) {
    return chess.activeChessConflict(db, userId, exceptGameId)
  },
  async onSeatFunded(db, id, userId, row) {
    if (userId !== row.creator) await chess.joinMatchInTx(db, id, userId)
  },
  async cancelUnfunded(db, id) {
    await db.query(
      `UPDATE chess_matches SET status = 'cancelled', cancelled_at = now()
       WHERE id = $1
         AND NOT EXISTS (
           SELECT 1 FROM wallet_tickets
           WHERE game_type = 'chess' AND game_id = $1 AND status IN ('pending', 'held')
         )`,
      [id],
    )
  },
  async listStaleOpenIds(pool) {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM chess_matches
       WHERE wallet_escrow AND status = 'open'
         AND created_at < now() - interval '15 minutes'`,
    )
    return rows.map((r) => r.id)
  },
}

/** Default escrow game registry used by API routes and wallet worker. */
export const escrowGames = new EscrowGameRegistry([pokerEscrowGame, chessEscrowGame])

export const registerEscrowGame = (mod: EscrowGameModule) => escrowGames.register(mod)
export const unregisterEscrowGame = (id: WalletGame) => escrowGames.unregister(id)
export const getEscrowGame = (id: WalletGame) => escrowGames.get(id)
export const listEscrowGames = () => escrowGames.list()
