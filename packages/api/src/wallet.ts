import { randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { withSerializable, type WalletGame } from '@poker/ledger'
import { inspectReceipt, receiptAction, validAccount, type WalletPolicy, type TxData } from '@poker/chain'
import {
  escrowGames,
  type EscrowGameModule,
  type EscrowGameRegistry,
} from './wallet-games.js'

export {
  escrowGames,
  EscrowGameRegistry,
  pokerEscrowGame,
  chessEscrowGame,
  registerEscrowGame,
  unregisterEscrowGame,
  getEscrowGame,
  listEscrowGames,
  type EscrowGameModule,
  type EscrowGameRow,
} from './wallet-games.js'

export class WalletError extends Error {
  readonly statusCode = 409
}

export async function walletReady(db: Pool | PoolClient, p?: WalletPolicy) {
  if (!p) return false
  const { rowCount } = await db.query(
    `SELECT 1 FROM wallet_cursor WHERE chain_id=$1 AND denom=$2 AND address=$3 AND sponsor=$4
     AND confirmations=$5 AND start_height=$6 AND gas=$7 AND gas_fee=$8
     AND healthy_at > now()-interval '45 seconds'`,
    [p.chainId, p.denom, p.address, p.sponsor, p.confirmations, p.startHeight, p.gas, p.gasFee],
  )
  return rowCount === 1
}

async function eligible(db: PoolClient, mod: EscrowGameModule, id: string, user: string) {
  const {
    rows: [account],
  } = await db.query(
    `SELECT wallet_address FROM users WHERE id=$1 AND (self_excluded_until IS NULL OR self_excluded_until<=now())`,
    [user],
  )
  if (!account?.wallet_address) return
  const conflict = await mod.activeConflict(db, user, id)
  if (!conflict) return account.wallet_address as string
}

export async function issueTicket(
  pool: Pool,
  p: WalletPolicy | undefined,
  game: WalletGame,
  id: string,
  user: string,
  registry: EscrowGameRegistry = escrowGames,
) {
  if (!p) throw new WalletError('Paid games are disabled')
  const mod = registry.get(game)
  if (!mod) throw new WalletError(`Unsupported paid game: ${game}`)
  return withSerializable(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [user])
    const row = await mod.lockGame(db, id)
    if (!row?.open || BigInt(row.amount) <= 0n) throw new WalletError('Game unavailable or legacy escrow')
    if (!(await walletReady(db, p))) throw new WalletError('Wallet reconciliation pending')
    const sender = await eligible(db, mod, id, user)
    if (!sender || !validAccount(sender, p.prefix) || [p.address, p.sponsor].includes(sender)) {
      throw new WalletError('A matching eligible wallet is required')
    }
    await db.query(
      `UPDATE wallet_tickets SET status='expired'
       WHERE ((game_type=$1 AND game_id=$2) OR user_id=$3) AND status='pending' AND expires_at<=now()`,
      [mod.id, id, user],
    )
    const { rows } = await db.query(
      `SELECT user_id,status FROM wallet_tickets WHERE game_type=$1 AND game_id=$2 AND status IN ('pending','held')`,
      [mod.id, id],
    )
    if (rows.some((t) => t.user_id === user))
      throw new WalletError('Already joined or awaiting confirmation. Do not send twice.')
    const { rowCount: otherPending } = await db.query(
      `SELECT 1 FROM wallet_tickets WHERE user_id=$1 AND NOT (game_type=$2 AND game_id=$3) AND status='pending'`,
      [user, mod.id, id],
    )
    if (otherPending)
      throw new WalletError('Another paid entry is awaiting confirmation. Do not send twice.')
    if (rows.length >= row.seats || (row.creator !== user && !rows.some((t) => t.status === 'held'))) {
      throw new WalletError('Game full or creator deposit pending')
    }
    const {
      rows: [rate],
    } = await db.query<{
      user_hour: string
      user_day: string
      grantee_hour: string
      grantee_day: string
      global_hour: string
    }>(
      `SELECT
         count(*) FILTER (WHERE user_id=$1 AND status IN ('pending','active') AND created_at>now()-interval '1 hour') AS user_hour,
         count(*) FILTER (WHERE user_id=$1 AND status IN ('pending','active') AND created_at>now()-interval '24 hours') AS user_day,
         count(*) FILTER (WHERE grantee=$2 AND status IN ('pending','active') AND created_at>now()-interval '1 hour') AS grantee_hour,
         count(*) FILTER (WHERE grantee=$2 AND status IN ('pending','active') AND created_at>now()-interval '24 hours') AS grantee_day,
         count(*) FILTER (WHERE status IN ('pending','active') AND created_at>now()-interval '1 hour') AS global_hour
       FROM wallet_feegrants`,
      [user, sender],
    )
    if (
      Number(rate.user_hour) >= p.grantMaxPerHour ||
      Number(rate.grantee_hour) >= p.grantMaxPerHour ||
      Number(rate.user_day) >= p.grantMaxPerDay ||
      Number(rate.grantee_day) >= p.grantMaxPerDay ||
      Number(rate.global_hour) >= p.grantGlobalPerHour
    ) {
      throw new WalletError('Sponsored gas rate limit reached. Try again later.')
    }
    const memo = 'M' + randomBytes(16).toString('hex')
    const legacyCol = mod.legacyTicketColumn
    const {
      rows: [ticket],
    } = legacyCol
      ? await db.query(
          `INSERT INTO wallet_tickets(memo,game_type,game_id,${legacyCol},user_id,sender,amount)
           VALUES ($1,$2,$3,$3,$4,$5,$6) RETURNING expires_at`,
          [memo, mod.id, id, user, sender, String(row.amount)],
        )
      : await db.query(
          `INSERT INTO wallet_tickets(memo,game_type,game_id,user_id,sender,amount)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING expires_at`,
          [memo, mod.id, id, user, sender, String(row.amount)],
        )
    await db.query(
      `INSERT INTO wallet_feegrants(ticket,user_id,grantee,amount,expires_at,status)
       VALUES ($1,$2,$3,$4,$5,'pending')`,
      [memo, user, sender, p.gasFee, ticket.expires_at],
    )
    return {
      memo,
      sender,
      depositAddress: p.address,
      amountUatom: String(row.amount),
      expiresAt: ticket.expires_at,
      chainId: p.chainId,
      denom: p.denom,
      sponsor: p.sponsor,
      gas: p.gas,
      gasFee: p.gasFee,
      feegrantStatus: 'pending' as const,
    }
  })
}

/** No client-supplied transaction hash or amount participates in accounting.
 * Lock in user, game, ticket order. Replay after a crash is a no-op. */
export async function ingestWalletTx(
  pool: Pool,
  policy: WalletPolicy,
  tx: TxData,
  head: number,
  registry: EscrowGameRegistry = escrowGames,
) {
  const r = inspectReceipt(tx, policy, head)
  if (!r) return
  await withSerializable(pool, async (db) => {
    const {
      rows: [hint],
    } = await db.query('SELECT * FROM wallet_tickets WHERE memo=$1', [r.memo])
    const game: WalletGame | undefined = hint?.game_type ?? (hint?.sng_id ? 'poker' : hint?.chess_id ? 'chess' : undefined)
    const id: string | undefined = hint?.game_id ?? hint?.sng_id ?? hint?.chess_id
    const mod = game ? registry.get(game) : undefined
    if (hint) await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [hint.user_id])
    const row = mod && id ? await mod.lockGame(db, id) : undefined
    const {
      rows: [ticket],
    } = await db.query('SELECT *,expires_at>now() AS valid FROM wallet_tickets WHERE memo=$1 FOR UPDATE', [r.memo])
    const canSeat =
      mod &&
      id &&
      ticket &&
      row?.open &&
      BigInt(row.amount) === r.amount &&
      (await eligible(db, mod, id, ticket.user_id)) === ticket.sender
    const action = receiptAction(r, ticket, Boolean(canSeat))
    const result = await db.query(
      `INSERT INTO wallet_receipts(hash,height,memo,sender,amount,disposition,ticket)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (hash) DO NOTHING`,
      [r.hash, r.height, r.memo, r.sender, String(r.amount), action, action === 'review' ? null : r.memo],
    )
    if (!result.rowCount) return
    if (action === 'review') {
      await db.query("INSERT INTO alerts(reason,detail) VALUES ('wallet_receipt_review',$1)", [
        JSON.stringify({ hash: r.hash }),
      ])
      return
    }
    if (action === 'refund') {
      await db.query("INSERT INTO wallet_payments(ticket,kind,amount,receipt) VALUES ($1,'refund',$2,$3)", [
        r.memo,
        String(r.amount),
        r.hash,
      ])
      if (ticket.status === 'pending')
        await db.query("UPDATE wallet_tickets SET status='expired' WHERE memo=$1", [r.memo])
      return
    }
    await db.query("UPDATE wallet_tickets SET status='held' WHERE memo=$1", [r.memo])
    await mod!.onSeatFunded(db, id!, ticket.user_id, row!)
  })
}

export interface PendingWalletTicket {
  memo: string
  sender: string
  depositAddress: string
  amountUatom: string
  expiresAt: string
  chainId: string
  denom: string
  sponsor: string
  gas: string
  gasFee: string
  feegrantStatus: 'pending' | 'active' | 'failed' | 'expired'
  feegrantError: string | null
  gameType: WalletGame
  gameId: string
}

export async function hasPendingTicket(pool: Pool, userId: string): Promise<boolean> {
  await pool.query(
    `UPDATE wallet_tickets SET status='expired'
     WHERE user_id=$1 AND status='pending' AND expires_at<=now()`,
    [userId],
  )
  const { rowCount } = await pool.query(
    `SELECT 1 FROM wallet_tickets
     WHERE user_id=$1 AND status='pending' AND expires_at>now()
     LIMIT 1`,
    [userId],
  )
  return (rowCount ?? 0) > 0
}

export async function getPendingTicket(
  pool: Pool,
  userId: string,
  p?: WalletPolicy,
): Promise<PendingWalletTicket | null> {
  const {
    rows: [row],
  } = await pool.query<{
    memo: string
    sender: string
    amount_uatom: string
    expires_at: Date | string
    game_type: WalletGame | null
    game_id: string | null
    sng_id: string | null
    chess_id: string | null
    feegrant_status: 'pending' | 'active' | 'failed' | 'expired' | null
    feegrant_error: string | null
  }>(
    `SELECT t.memo, t.sender, t.amount::text AS amount_uatom, t.expires_at,
            t.game_type, COALESCE(t.game_id, t.sng_id, t.chess_id) AS game_id,
            t.sng_id, t.chess_id,
            g.status AS feegrant_status, g.error AS feegrant_error
     FROM wallet_tickets t
     LEFT JOIN wallet_feegrants g ON g.ticket = t.memo
     WHERE t.user_id = $1 AND t.status = 'pending' AND t.expires_at > now()
     ORDER BY t.expires_at DESC
     LIMIT 1`,
    [userId],
  )
  if (!row || !row.game_id) return null

  let scope: {
    depositAddress: string
    chainId: string
    denom: string
    sponsor: string
    gas: string
    gasFee: string
  } | null = p
    ? {
        depositAddress: p.address,
        chainId: p.chainId,
        denom: p.denom,
        sponsor: p.sponsor,
        gas: p.gas,
        gasFee: p.gasFee,
      }
    : null

  if (!scope) {
    const {
      rows: [cursor],
    } = await pool.query<{
      address: string
      chain_id: string
      denom: string
      sponsor: string
      gas: string
      gas_fee: string
    }>(`SELECT address, chain_id, denom, sponsor, gas::text, gas_fee::text FROM wallet_cursor LIMIT 1`)
    if (!cursor) return null
    scope = {
      depositAddress: cursor.address,
      chainId: cursor.chain_id,
      denom: cursor.denom,
      sponsor: cursor.sponsor,
      gas: cursor.gas,
      gasFee: cursor.gas_fee,
    }
  }

  const gameType: WalletGame = row.game_type ?? (row.sng_id ? 'poker' : 'chess')
  const expiresAt = row.expires_at instanceof Date ? row.expires_at.toISOString() : new Date(row.expires_at).toISOString()
  return {
    memo: row.memo,
    sender: row.sender,
    depositAddress: scope.depositAddress,
    amountUatom: row.amount_uatom,
    expiresAt,
    chainId: scope.chainId,
    denom: scope.denom,
    sponsor: scope.sponsor,
    gas: scope.gas,
    gasFee: scope.gasFee,
    feegrantStatus: row.feegrant_status ?? 'pending',
    feegrantError: row.feegrant_error ?? null,
    gameType,
    gameId: row.game_id,
  }
}

export async function cancelTicket(
  pool: Pool,
  memo: string,
  user: string,
  registry: EscrowGameRegistry = escrowGames,
) {
  return withSerializable(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [user])
    const {
      rows: [t],
    } = await db.query(
      "SELECT game_type,game_id,sng_id,chess_id FROM wallet_tickets WHERE memo=$1 AND user_id=$2 AND status='pending'",
      [memo, user],
    )
    if (!t) return false
    const game: WalletGame = t.game_type ?? (t.sng_id ? 'poker' : 'chess')
    const id: string = t.game_id ?? t.sng_id ?? t.chess_id
    const mod = registry.get(game)
    const row = mod ? await mod.lockGame(db, id) : undefined
    const result = await db.query(
      "UPDATE wallet_tickets SET status='expired' WHERE memo=$1 AND status='pending'",
      [memo],
    )
    if (!result.rowCount) return false
    await db.query(
      "UPDATE wallet_feegrants SET status='expired',updated_at=now() WHERE ticket=$1 AND status='pending'",
      [memo],
    )
    if (mod && row?.open && row.creator === user) {
      await mod.cancelUnfunded(db, id)
    }
    return true
  })
}

export async function expireWalletGames(
  pool: Pool,
  registry: EscrowGameRegistry = escrowGames,
) {
  await pool.query("UPDATE wallet_tickets SET status='expired' WHERE status='pending' AND expires_at<=now()")
  await pool.query(
    `UPDATE wallet_feegrants g SET status='expired',updated_at=now()
     FROM wallet_tickets t
     WHERE g.ticket=t.memo AND g.status='pending' AND (g.expires_at<=now() OR t.status<>'pending')`,
  )
  // A lost browser or crash between creation and ticket issuance must not
  // strand an open game. Lock the game before checking for held receipts.
  for (const mod of registry.list()) {
    const staleIds = await mod.listStaleOpenIds(pool)
    for (const id of staleIds)
      await withSerializable(pool, async (db) => {
        const row = await mod.lockGame(db, id)
        if (!row?.open) return
        const { rowCount } = await db.query(
          `SELECT 1 FROM wallet_tickets WHERE game_type=$1 AND game_id=$2 AND status IN ('held','pending')`,
          [mod.id, id],
        )
        if (!rowCount) await mod.cancelUnfunded(db, id)
      })
  }
}
