import type { PoolClient } from 'pg'

export type BuiltinWalletGame = 'poker' | 'chess'
export type WalletGame = string

export const WALLET_GAME_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/

export function assertWalletGame(game: WalletGame): WalletGame {
  if (!WALLET_GAME_ID_RE.test(game)) {
    throw new Error(`Invalid wallet game identifier: ${game}`)
  }
  return game
}

/** Legacy FK column on wallet_tickets for built-in games (null for plugin games). */
export const gameColumn = (game: WalletGame): 'sng_id' | 'chess_id' | null =>
  game === 'poker' ? 'sng_id' : game === 'chess' ? 'chess_id' : null

/** Called inside the game transaction, with the game row locked. The journal
 * is independent of withdrawable balances. Only a verified receipt can fund a seat. */
export async function assertFunded(
  db: PoolClient,
  game: WalletGame,
  id: string,
  players: string[],
  buyin: bigint,
) {
  assertWalletGame(game)
  const { rows } = await db.query(
    `SELECT t.user_id FROM wallet_tickets t JOIN wallet_receipts r ON r.ticket=t.memo
     WHERE t.game_type=$1 AND t.game_id=$2 AND t.status='held' AND r.disposition='held'
       AND r.sender=t.sender AND t.amount=$3 AND r.amount=t.amount FOR UPDATE OF t`,
    [game, id, String(buyin)],
  )
  const funded = new Set(rows.map((r) => r.user_id))
  if (
    !players.length ||
    players.length !== funded.size ||
    new Set(players).size !== players.length ||
    players.some((uid) => !funded.has(uid))
  )
    throw new Error('Unfunded wallet seat')
}

/** Release either one waiting seat or the entire game, including pending invitations. */
export async function refundWallet(db: PoolClient, game: WalletGame, id: string, user?: string) {
  assertWalletGame(game)
  const { rows } = await db.query(
    `UPDATE wallet_tickets SET status=CASE WHEN status='pending' THEN 'expired' ELSE 'refunded' END
     WHERE game_type=$1 AND game_id=$2 AND ($3::uuid IS NULL OR user_id=$3) AND status IN ('held','pending')
     RETURNING memo,status`,
    [game, id, user ?? null],
  )
  for (const ticket of rows) {
    if (ticket.status !== 'refunded') continue
    const result = await db.query(
      `INSERT INTO wallet_payments(ticket,kind,amount,receipt)
       SELECT ticket,'refund',amount,hash FROM wallet_receipts WHERE ticket=$1 AND disposition='held'`,
      [ticket.memo],
    )
    if (result.rowCount !== 1) throw new Error('Missing refund receipt')
  }
}

export function checkPot(held: Map<string, bigint>, awards: Map<string, bigint>, pot: bigint) {
  const sum = (m: Map<string, bigint>) => [...m.values()].reduce((a, b) => a + b, 0n)
  if (
    pot <= 0n ||
    sum(held) !== pot ||
    sum(awards) !== pot ||
    [...awards].some(([uid, amount]) => !held.has(uid) || amount < 0n)
  ) {
    throw new Error('Wallet prize allocation does not match funded pot')
  }
}

export async function settleWallet(
  db: PoolClient,
  game: WalletGame,
  id: string,
  awards: Map<string, bigint>,
  pot: bigint,
) {
  assertWalletGame(game)
  const { rows } = await db.query(
    `UPDATE wallet_tickets SET status='settled' WHERE game_type=$1 AND game_id=$2 AND status='held'
     RETURNING memo,user_id,amount`,
    [game, id],
  )
  checkPot(new Map(rows.map((t) => [t.user_id, BigInt(t.amount)])), awards, pot)
  for (const t of rows) {
    const amount = awards.get(t.user_id) ?? 0n
    if (amount > 0n)
      await db.query(`INSERT INTO wallet_payments(ticket,kind,amount) VALUES ($1,'prize',$2)`, [
        t.memo,
        String(amount),
      ])
  }
}
