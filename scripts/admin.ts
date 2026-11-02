/**
 * scripts/admin.ts — operator CLI for needs_review states.
 *
 * Usage: pnpm admin <command> [args]
 *
 * Commands:
 *   list
 *   show withdrawal <id> [--rpc-url <url>]
 *   show sng <id>
 *   resolve-withdrawal <id> --landed --txhash <hash> [--rpc-url <url>]
 *   resolve-withdrawal <id> --did-not-land [--rpc-url <url>]
 *   resolve-sng <id> --cancel-refund
 *   resolve-sng <id> --force-results <json>
 *   unmatched
 *   resolve-unmatched <id> --user <telegramId>
 *   solvency
 */

import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import pg from 'pg'
import * as ledger from '../packages/ledger/src/index.js'
import {
  transition,
  resolveUnmatched as chainResolveUnmatched,
  reconcileSolvency,
  createRpcAdapter,
  checkTxByHash,
} from '../packages/chain/src/index.js'
import type { WithdrawalRow } from '../packages/chain/src/index.js'
import { cancelSng, recordResults, getSng } from '../packages/sng/src/index.js'

// ── Types ─────────────────────────────────────────────────────────────────────

/** Injectable for tests — avoids real RPC calls. */
export interface ChainChecker {
  checkTx(hash: string): Promise<{ found: boolean; code: number | undefined }>
}

// ── Formatting ────────────────────────────────────────────────────────────────

function fmtAmount(uatom: bigint): string {
  const neg = uatom < 0n
  const abs = neg ? -uatom : uatom
  const atom = (Number(abs) / 1_000_000).toFixed(6)
  const sign = neg ? '-' : ''
  return `${sign}${abs} uatom (${sign}${atom} ATOM)`
}

// ── Database ──────────────────────────────────────────────────────────────────

function makePool(databaseUrl: string): pg.Pool {
  pg.types.setTypeParser(20, BigInt) // bigint columns → BigInt
  return new pg.Pool({ connectionString: databaseUrl })
}

export async function logAdminAction(
  pool: pg.Pool,
  command: string,
  targetType: string | null,
  targetId: string | null,
  detail: Record<string, unknown> = {},
): Promise<void> {
  const operator = process.env['USER'] ?? 'unknown'
  await pool.query(
    `INSERT INTO admin_actions (operator, command, target_type, target_id, detail)
     VALUES ($1, $2, $3, $4, $5)`,
    [operator, command, targetType, targetId, JSON.stringify(detail)],
  )
}

// ── Confirmation ──────────────────────────────────────────────────────────────

async function confirm(prompt: string, required: string): Promise<void> {
  const rl = createInterface({ input: stdin, output: stdout })
  const answer = await rl.question(`\n${prompt}\nType "${required}" to confirm: `)
  rl.close()
  if (answer.trim() !== required) {
    console.log('Aborted.')
    process.exit(0)
  }
}

// ── Read-only commands ────────────────────────────────────────────────────────

export async function listNeedsReview(pool: pg.Pool): Promise<void> {
  const [{ rows: wRows }, { rows: sRows }, { rows: rRows }] = await Promise.all([
    pool.query<WithdrawalRow & { created_at: Date }>(
      `SELECT id, amount_uatom, fee_uatom, to_address, txhash, failure_reason, created_at
       FROM withdrawals WHERE status = 'needs_review' ORDER BY created_at DESC`,
    ),
    pool.query<{ id: string; prize_pool_uatom: bigint; created_at: Date }>(
      `SELECT id, prize_pool_uatom, created_at FROM sngs WHERE status = 'needs_review' ORDER BY created_at DESC`,
    ),
    pool.query<{ table_id: string; sng_id: string; updated_at: Date }>(
      `SELECT table_id, sng_id, updated_at FROM room_registry WHERE status = 'needs_review' ORDER BY updated_at DESC`,
    ),
  ])

  console.log('\n── Withdrawals ──────────────────────────────────────────────────────────────')
  if (wRows.length === 0) {
    console.log('  (none)')
  } else {
    for (const w of wRows) {
      console.log(`  withdrawal  ${w.id}`)
      console.log(`    amount:   ${fmtAmount(BigInt(w.amount_uatom))}   fee: ${fmtAmount(BigInt(w.fee_uatom))}`)
      console.log(`    to:       ${w.to_address}`)
      console.log(`    txhash:   ${w.txhash ?? '(none — never broadcast)'}`)
      console.log(`    reason:   ${w.failure_reason ?? '(none)'}`)
      console.log(`    created:  ${w.created_at.toISOString()}`)
      console.log(`    → pnpm admin show withdrawal ${w.id}`)
    }
  }

  console.log('\n── SNGs (launchRoom failure) ─────────────────────────────────────────────────')
  if (sRows.length === 0) {
    console.log('  (none)')
  } else {
    for (const s of sRows) {
      console.log(`  sng  ${s.id}`)
      console.log(`    prize_pool: ${fmtAmount(BigInt(s.prize_pool_uatom))}`)
      console.log(`    created:    ${s.created_at.toISOString()}`)
      console.log(`    → pnpm admin resolve-sng ${s.id} --cancel-refund`)
    }
  }

  console.log('\n── Rooms (gateway crash — no hand history) ───────────────────────────────────')
  if (rRows.length === 0) {
    console.log('  (none)')
  } else {
    for (const r of rRows) {
      console.log(`  room  ${r.table_id}   sng: ${r.sng_id}`)
      console.log(`    updated:  ${r.updated_at.toISOString()}`)
      console.log(`    → pnpm admin resolve-sng ${r.sng_id} --cancel-refund`)
      console.log(`      or      pnpm admin resolve-sng ${r.sng_id} --force-results '[{"userId":"...","place":1}]'`)
    }
  }
  console.log()
}

export async function showWithdrawal(
  pool: pg.Pool,
  id: string,
  chainChecker?: ChainChecker,
): Promise<void> {
  const { rows: wRows } = await pool.query<WithdrawalRow>(
    `SELECT * FROM withdrawals WHERE id = $1`,
    [id],
  )
  if (!wRows[0]) { console.error(`Withdrawal ${id} not found`); return }
  const w = wRows[0]

  const [{ rows: uRows }, balance, { rows: lRows }] = await Promise.all([
    pool.query<{ telegram_id: string; memo_code: string; first_name: string | null; username: string | null }>(
      `SELECT telegram_id, memo_code, first_name, username FROM users WHERE id = $1`,
      [w.user_id],
    ),
    ledger.getBalance(w.user_id),
    pool.query(
      `SELECT id, amount_uatom, reason, idempotency_key, created_at
       FROM ledger_entries WHERE ref_type = 'withdrawal_id' AND ref_id = $1 ORDER BY id`,
      [id],
    ),
  ])
  const user = uRows[0]

  console.log('\n── Withdrawal ───────────────────────────────────────────────────────────────')
  console.log(`  id:       ${w.id}`)
  console.log(`  status:   ${w.status}`)
  console.log(`  amount:   ${fmtAmount(BigInt(w.amount_uatom))}`)
  console.log(`  fee:      ${fmtAmount(BigInt(w.fee_uatom))}`)
  console.log(`  net:      ${fmtAmount(BigInt(w.net_uatom))}`)
  console.log(`  to:       ${w.to_address}`)
  console.log(`  txhash:   ${w.txhash ?? '(none)'}`)
  console.log(`  sequence: ${w.sequence ?? '(none)'}`)
  console.log(`  reason:   ${w.failure_reason ?? '(none)'}`)

  console.log('\n── User ─────────────────────────────────────────────────────────────────────')
  if (user) {
    console.log(`  telegram_id:  ${user.telegram_id}`)
    console.log(`  memo_code:    ${user.memo_code}`)
    console.log(`  name:         ${user.first_name ?? '(none)'}  @${user.username ?? '(none)'}`)
  }
  console.log(`  balance:      ${fmtAmount(balance)}`)

  console.log('\n── Ledger entries ───────────────────────────────────────────────────────────')
  if (lRows.length === 0) {
    console.log('  (none)')
  } else {
    for (const e of lRows) {
      console.log(`  ${e.id}  ${String(e.reason).padEnd(15)}  ${fmtAmount(BigInt(e.amount_uatom))}  [${e.idempotency_key}]`)
    }
  }

  if (w.txhash && chainChecker) {
    console.log('\n── On-chain check ───────────────────────────────────────────────────────────')
    const result = await chainChecker.checkTx(w.txhash)
    if (!result.found) {
      console.log(`  ${w.txhash}  NOT FOUND on chain`)
    } else {
      const status = result.code === 0 ? 'SUCCESS (landed)' : `FAILED (code=${result.code})`
      console.log(`  ${w.txhash}  ${status}`)
    }
  }
  console.log()
}

export async function showSng(pool: pg.Pool, id: string): Promise<void> {
  const detail = await getSng(pool, id)
  if (!detail) { console.error(`SNG ${id} not found`); return }
  const { id: sngId, status, prize_pool_uatom, template, registrations } = detail

  console.log('\n── SNG ──────────────────────────────────────────────────────────────────────')
  console.log(`  id:          ${sngId}`)
  console.log(`  status:      ${status}`)
  console.log(`  prize_pool:  ${fmtAmount(BigInt(prize_pool_uatom))}`)
  console.log(`  template:    ${template.name}  (buyin: ${fmtAmount(BigInt(template.buyin_uatom))}  fee: ${fmtAmount(BigInt(template.fee_uatom))})`)
  console.log(`  players:     ${registrations.length} / ${template.max_players}`)

  console.log('\n── Registrations ────────────────────────────────────────────────────────────')
  for (const r of registrations) {
    const seat = r.seat_index != null ? `seat ${r.seat_index}` : 'no seat'
    const place = r.finish_place != null ? `place ${r.finish_place}  payout ${fmtAmount(BigInt(r.payout_uatom ?? 0n))}` : 'in progress'
    console.log(`  ${r.user_id}  ${seat}  ${place}`)
  }
  console.log()
}

export async function listUnmatched(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query(
    `SELECT id, txhash, from_address, amount_uatom, memo, height, created_at
     FROM unmatched_deposits WHERE status = 'pending' ORDER BY created_at DESC`,
  )
  console.log('\n── Unmatched deposits ───────────────────────────────────────────────────────')
  if (rows.length === 0) {
    console.log('  (none)')
  } else {
    for (const r of rows) {
      console.log(`  id: ${r.id}   txhash: ${r.txhash}`)
      console.log(`    from:    ${r.from_address}`)
      console.log(`    amount:  ${fmtAmount(BigInt(r.amount_uatom))}`)
      console.log(`    memo:    ${r.memo ?? '(none)'}`)
      console.log(`    height:  ${r.height}`)
      console.log(`    created: ${r.created_at.toISOString()}`)
      console.log(`    → pnpm admin resolve-unmatched ${r.id} --user <telegramId>`)
    }
  }
  console.log()
}

export async function runSolvency(
  pool: pg.Pool,
  balance: { getBalance(addr: string): Promise<bigint> },
  depositAddress: string,
): Promise<void> {
  console.log('\nRunning solvency check...')
  const report = await reconcileSolvency(pool, balance, depositAddress)
  const ok = report.drift === 0n
  console.log('\n── Solvency ─────────────────────────────────────────────────────────────────')
  console.log(`  ok:            ${ok}`)
  console.log(`  userLedgerSum: ${fmtAmount(report.userLedgerSum)}`)
  console.log(`  chainBalance:  ${fmtAmount(report.chainBalance)}`)
  console.log(`  inFlight:      ${fmtAmount(report.inFlightUatom)}`)
  console.log(`  drift:         ${fmtAmount(report.drift)}  ${ok ? '✓' : '⚠️  DRIFT DETECTED'}`)
  console.log()
}

// ── Mutating commands ─────────────────────────────────────────────────────────

/**
 * Mark a needs_review withdrawal as confirmed (it did land on chain).
 * Refuses if chain check shows the tx failed or was not found.
 */
export async function resolveWithdrawalLanded(
  pool: pg.Pool,
  id: string,
  txhash: string,
  chainChecker: ChainChecker,
): Promise<void> {
  const { rows } = await pool.query<WithdrawalRow>(`SELECT * FROM withdrawals WHERE id = $1`, [id])
  const w = rows[0]
  if (!w) throw new Error(`Withdrawal ${id} not found`)
  if (w.status !== 'needs_review') throw new Error(`Withdrawal is in status '${w.status}', expected needs_review`)

  const result = await chainChecker.checkTx(txhash)
  if (!result.found) throw new Error(`TX ${txhash} not found on chain — cannot mark as landed`)
  if (result.code !== 0) throw new Error(`TX ${txhash} has code=${result.code} (failed) — contradicts --landed. Use --did-not-land.`)

  await transition(pool, id, 'needs_review', 'confirmed', { txhash })
  await logAdminAction(pool, 'resolve-withdrawal --landed', 'withdrawal', id, { txhash })
}

/**
 * Mark a needs_review withdrawal as failed and post a compensating refund.
 * Refuses if chain check shows the tx succeeded.
 * Idempotent: if already failed, just re-posts the refund (idempotency key prevents double-credit).
 */
export async function resolveWithdrawalDidNotLand(
  pool: pg.Pool,
  id: string,
  chainChecker?: ChainChecker,
): Promise<void> {
  const { rows } = await pool.query<WithdrawalRow>(`SELECT * FROM withdrawals WHERE id = $1`, [id])
  const w = rows[0]
  if (!w) throw new Error(`Withdrawal ${id} not found`)
  if (w.status !== 'needs_review' && w.status !== 'failed') {
    throw new Error(`Withdrawal is in status '${w.status}', expected needs_review or failed`)
  }

  if (w.txhash && chainChecker) {
    const result = await chainChecker.checkTx(w.txhash)
    if (result.found && result.code === 0) {
      throw new Error(`TX ${w.txhash} landed on chain (code=0) — contradicts --did-not-land. Use --landed.`)
    }
  }

  if (w.status === 'needs_review') {
    await transition(pool, id, 'needs_review', 'failed')
  }

  const houseId = await ledger.getHouseUserId()
  // Same idempotency keys as the withdrawal worker's postRefund — prevents double-credit.
  await ledger.post([
    {
      user_id: w.user_id,
      amount_uatom: BigInt(w.amount_uatom),
      reason: 'adjustment',
      ref_type: 'withdrawal_id',
      ref_id: w.id,
      idempotency_key: `withdrawal_refund:${w.id}`,
    },
    {
      user_id: houseId,
      amount_uatom: -BigInt(w.amount_uatom),
      reason: 'adjustment',
      ref_type: 'withdrawal_id',
      ref_id: w.id,
      idempotency_key: `withdrawal_refund:${w.id}:house`,
    },
  ])

  await logAdminAction(pool, 'resolve-withdrawal --did-not-land', 'withdrawal', id, {
    txhash: w.txhash,
    refunded_uatom: String(w.amount_uatom),
  })
}

/**
 * Cancel an SNG and refund all registrants.
 * Uses force=true so it also handles running/needs_review SNGs (gateway crash recovery).
 */
export async function resolveSngCancelRefund(pool: pg.Pool, id: string): Promise<void> {
  await cancelSng(pool, id, 'admin cancel-refund', true)
  // If this was a gateway crash room, mark it finished to clear the needs_review status.
  await pool.query(
    `UPDATE room_registry SET status = 'finished', updated_at = now()
     WHERE sng_id = $1 AND status = 'needs_review'`,
    [id],
  )
  await logAdminAction(pool, 'resolve-sng --cancel-refund', 'sng', id, {})
}

/**
 * Record final placements for an SNG whose hand history was recovered or reconstructed.
 * JSON format: [{"userId":"<uuid>","place":1}, ...]
 */
export async function resolveSngForceResults(
  pool: pg.Pool,
  id: string,
  placements: { userId: string; place: number }[],
): Promise<void> {
  await recordResults(pool, id, placements)
  await pool.query(
    `UPDATE room_registry SET status = 'finished', updated_at = now()
     WHERE sng_id = $1 AND status = 'needs_review'`,
    [id],
  )
  await logAdminAction(pool, 'resolve-sng --force-results', 'sng', id, { placements })
}

/**
 * Credit an unmatched deposit to a user identified by Telegram ID.
 * Uses the existing resolveUnmatched which is idempotent.
 */
export async function resolveUnmatchedDeposit(
  pool: pg.Pool,
  unmatchedId: number,
  telegramId: bigint,
): Promise<void> {
  const user = await ledger.getUserByTelegramId(telegramId)
  if (!user) throw new Error(`No user found with telegram_id ${telegramId}`)

  await chainResolveUnmatched(pool, unmatchedId, user.id)
  await logAdminAction(pool, 'resolve-unmatched', 'unmatched_deposit', String(unmatchedId), {
    telegram_id: String(telegramId),
    user_id: user.id,
  })
}

// ── CLI entry point ───────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const cmd = args[0]

  const databaseUrl = process.env['DATABASE_URL']
  if (!databaseUrl) { console.error('DATABASE_URL is required'); process.exit(1) }

  const pool = makePool(databaseUrl)
  ledger.init({ connectionString: databaseUrl })

  const rpcUrl = getArg(args, '--rpc-url') ?? process.env['RPC_URL']
  const depositAddress = process.env['DEPOSIT_ADDRESS']

  try {
    switch (cmd) {
      case 'list':
        await listNeedsReview(pool)
        break

      case 'show': {
        const type = args[1]
        const id = args[2]
        if (!id) { usage(); break }
        if (type === 'withdrawal') {
          const checker = rpcUrl ? makeChainChecker(rpcUrl) : undefined
          await showWithdrawal(pool, id, checker)
        } else if (type === 'sng') {
          await showSng(pool, id)
        } else {
          usage()
        }
        break
      }

      case 'resolve-withdrawal': {
        const id = args[1]
        if (!id) { usage(); break }
        const checker = rpcUrl ? makeChainChecker(rpcUrl) : undefined

        if (args.includes('--landed')) {
          const { rows } = await pool.query<{ txhash: string | null }>(`SELECT txhash FROM withdrawals WHERE id = $1`, [id])
          const row = rows[0]
          if (!row) { console.error(`Withdrawal ${id} not found`); process.exit(1) }
          const txhash = getArg(args, '--txhash') ?? row.txhash ?? undefined
          if (!txhash) {
            console.error('--txhash <hash> is required for --landed when the row has no txhash')
            process.exit(1)
          }
          if (!checker) {
            console.error('RPC_URL is required to verify on-chain state for --landed')
            process.exit(1)
          }
          await confirm(
            `Mark withdrawal ${id} as CONFIRMED.\n  txhash: ${txhash}\n  No ledger change — debit already posted at request time.`,
            `confirm-landed-${id.slice(0, 8)}`,
          )
          await resolveWithdrawalLanded(pool, id, txhash, checker)
          console.log('✓ Marked confirmed.')

        } else if (args.includes('--did-not-land')) {
          const { rows } = await pool.query<WithdrawalRow>(`SELECT * FROM withdrawals WHERE id = $1`, [id])
          const row = rows[0]
          if (!row) { console.error(`Withdrawal ${id} not found`); process.exit(1) }
          await confirm(
            `Mark withdrawal ${id} as FAILED and post refund.\n  refund: ${fmtAmount(BigInt(row.amount_uatom))} → user ${row.user_id}`,
            `confirm-refund-${id.slice(0, 8)}`,
          )
          await resolveWithdrawalDidNotLand(pool, id, checker)
          console.log('✓ Marked failed, refund posted.')

        } else {
          usage()
        }
        break
      }

      case 'resolve-sng': {
        const id = args[1]
        if (!id) { usage(); break }

        if (args.includes('--cancel-refund')) {
          const detail = await getSng(pool, id)
          if (!detail) { console.error(`SNG ${id} not found`); process.exit(1) }
          const count = detail.registrations.length
          await confirm(
            `Cancel SNG ${id} and refund ${count} registrant(s).\n  prize_pool: ${fmtAmount(BigInt(detail.prize_pool_uatom))}`,
            `confirm-cancel-${id.slice(0, 8)}`,
          )
          await resolveSngCancelRefund(pool, id)
          console.log('✓ SNG cancelled, refunds posted.')

        } else if (args.includes('--force-results')) {
          const json = getArg(args, '--force-results')
          if (!json) { console.error('--force-results requires a JSON argument'); process.exit(1) }
          let placements: { userId: string; place: number }[]
          try {
            placements = JSON.parse(json)
          } catch {
            console.error('--force-results value is not valid JSON'); process.exit(1)
          }
          await confirm(
            `Force-record results for SNG ${id}.\n  placements: ${JSON.stringify(placements)}`,
            `confirm-results-${id.slice(0, 8)}`,
          )
          await resolveSngForceResults(pool, id, placements)
          console.log('✓ Results recorded.')

        } else {
          usage()
        }
        break
      }

      case 'unmatched':
        await listUnmatched(pool)
        break

      case 'resolve-unmatched': {
        const id = Number(args[1])
        if (!id) { usage(); break }
        const telegramIdStr = getArg(args, '--user')
        if (!telegramIdStr) { console.error('--user <telegramId> is required'); process.exit(1) }
        const telegramId = BigInt(telegramIdStr)

        const { rows: uRows } = await pool.query(
          `SELECT * FROM users WHERE telegram_id = $1`,
          [String(telegramId)],
        )
        const { rows: dRows } = await pool.query(
          `SELECT * FROM unmatched_deposits WHERE id = $1`,
          [id],
        )
        if (!dRows[0]) { console.error(`Unmatched deposit ${id} not found`); process.exit(1) }
        const dep = dRows[0]
        const user = uRows[0]

        if (!user) {
          console.error(`No user found with telegram_id ${telegramId}`)
          process.exit(1)
        }

        await confirm(
          `Credit unmatched deposit ${id} to user ${user.id}.\n` +
          `  telegram_id: ${user.telegram_id}  name: ${user.first_name ?? '(none)'}  @${user.username ?? '(none)'}\n` +
          `  amount: ${fmtAmount(BigInt(dep.amount_uatom))}  from: ${dep.from_address}\n` +
          `  txhash: ${dep.txhash}`,
          `confirm-credit-${user.telegram_id}`,
        )
        await resolveUnmatchedDeposit(pool, id, telegramId)
        console.log('✓ Deposit credited.')
        break
      }

      case 'solvency': {
        if (!rpcUrl) { console.error('RPC_URL is required for solvency check'); process.exit(1) }
        if (!depositAddress) { console.error('DEPOSIT_ADDRESS is required'); process.exit(1) }
        const rpc = await createRpcAdapter(rpcUrl)
        await runSolvency(pool, rpc, depositAddress)
        break
      }

      default:
        usage()
    }
  } finally {
    await ledger.close()
    await pool.end()
  }
}

function getArg(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

function makeChainChecker(rpcUrl: string): ChainChecker {
  return { checkTx: (hash) => checkTxByHash(rpcUrl, hash) }
}

function usage(): void {
  console.error(`
Usage: pnpm admin <command>

Commands:
  list
  show withdrawal <id> [--rpc-url <url>]
  show sng <id>
  resolve-withdrawal <id> --landed --txhash <hash> [--rpc-url <url>]
  resolve-withdrawal <id> --did-not-land [--rpc-url <url>]
  resolve-sng <id> --cancel-refund
  resolve-sng <id> --force-results '[{"userId":"...","place":1}]'
  unmatched
  resolve-unmatched <id> --user <telegramId>
  solvency

Environment:
  DATABASE_URL      required for all commands
  RPC_URL           required for: show withdrawal (on-chain check), resolve-withdrawal, solvency
  DEPOSIT_ADDRESS   required for: solvency
`.trim())
  process.exit(1)
}

// Run only when invoked as CLI, not when imported by tests
if (/admin\.(ts|js)$/.test(process.argv[1] ?? '')) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
