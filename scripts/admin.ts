/**
 * scripts/admin.ts — operator CLI for needs_review states.
 *
 * Usage: pnpm admin <command> [args]
 *
 * Commands (same game actions as the admin page, /api/admin):
 *   list                                   everything that needs a person
 *   show game <id>
 *   resolve-game <id> --settle|--restart|--refund
 *   alerts
 *   resolve-alert <id>
 *   show withdrawal <id> [--rpc-url <url>]
 *   resolve-withdrawal <id> --landed --txhash <hash> [--rpc-url <url>]
 *   resolve-withdrawal <id> --did-not-land [--rpc-url <url>]
 *   unmatched
 *   resolve-unmatched <id> --user <telegramId|walletAddress>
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
import { pausedGames, pausedGame, resolveGame } from '../packages/sng/src/index.js'
import type { PausedGame, Resolution } from '../packages/sng/src/index.js'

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

const RESOLVE_HINT: Record<Resolution, string> = {
  settle: 'record the result its hand history has',
  restart: 'deal the table again from the start, same players',
  refund: 'cancel and give every entrant their buy-in back',
}

function printGame(g: PausedGame): void {
  console.log(`  ${g.kind}  ${g.id}   ${g.status}`)
  console.log(`    players: ${g.players}   buy-in: ${fmtAmount(BigInt(g.buyInUatom))}   pool: ${fmtAmount(BigInt(g.prizePoolUatom))}`)
  console.log(`    created: ${g.createdAt.toISOString()}`)
  for (const t of g.tables) {
    console.log(`    table ${t.id}   room: ${t.room ?? 'never recorded'}   ${t.finished ? 'result saved' : `${t.out} of ${t.players} out`}`)
  }
  for (const how of g.resolutions) console.log(`    → pnpm admin resolve-game ${g.id} --${how}   (${RESOLVE_HINT[how]})`)
}

/** Everything that needs a person: paused games, open alerts, withdrawals in review. */
export async function listNeedsReview(pool: pg.Pool): Promise<void> {
  const [games, { rows: wRows }, { rows: alerts }] = await Promise.all([
    pausedGames(pool),
    pool.query<WithdrawalRow & { created_at: Date }>(
      `SELECT id, amount_uatom, fee_uatom, to_address, txhash, failure_reason, created_at
       FROM withdrawals WHERE status = 'needs_review' ORDER BY created_at DESC`,
    ),
    pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM alerts WHERE resolved_at IS NULL`),
  ])

  console.log('\n── Paused games ─────────────────────────────────────────────────────────────')
  if (games.length === 0) console.log('  (none)')
  for (const g of games) printGame(g)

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

  console.log(`\n── Alerts: ${alerts[0]!.n} open${alerts[0]!.n > 0 ? ' → pnpm admin alerts' : ''}`)
  console.log()
}

export async function listAlerts(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ id: string; reason: string; detail: object; created_at: Date }>(
    `SELECT id::text, reason, detail, created_at FROM alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 100`,
  )
  console.log('\n── Open alerts ──────────────────────────────────────────────────────────────')
  if (rows.length === 0) console.log('  (none)')
  for (const a of rows) {
    console.log(`  ${a.id}  ${a.created_at.toISOString()}  ${a.reason}`)
    console.log(`    ${JSON.stringify(a.detail)}`)
    console.log(`    → pnpm admin resolve-alert ${a.id}`)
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

export async function showGame(pool: pg.Pool, id: string): Promise<void> {
  const game = await pausedGame(pool, id)
  if (!game) { console.log(`Game ${id} is not paused (or does not exist).`); return }
  console.log('\n── Game ─────────────────────────────────────────────────────────────────────')
  printGame(game)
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

/** `who` is a Telegram user id, or a wallet address (a web player). */
export async function findUser(who: string): Promise<ledger.User | null> {
  return /^\d+$/.test(who) ? ledger.getUserByTelegramId(BigInt(who)) : ledger.getUserByWalletAddress(who)
}

export async function resolveUnmatchedDeposit(
  pool: pg.Pool,
  unmatchedId: number,
  who: string,
): Promise<void> {
  const user = await findUser(who)
  if (!user) throw new Error(`No user ${who}`)

  await chainResolveUnmatched(pool, unmatchedId, user.id)
  await logAdminAction(pool, 'resolve-unmatched', 'unmatched_deposit', String(unmatchedId), {
    user: who,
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
        } else if (type === 'game') {
          await showGame(pool, id)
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

      case 'resolve-game': {
        const id = args[1]
        const how = (['settle', 'restart', 'refund'] as const).find(h => args.includes(`--${h}`))
        if (!id || !how) { usage(); break }
        const game = await pausedGame(pool, id)
        if (!game) { console.error(`Game ${id} is not paused (or does not exist)`); process.exit(1) }
        printGame(game)
        await confirm(`${how[0]!.toUpperCase()}${how.slice(1)} this ${game.kind}: ${RESOLVE_HINT[how]}.`, `${how}-${id.slice(0, 8)}`)
        await resolveGame(pool, id, how, process.env['USER'] ?? 'cli')
        console.log(`✓ Done.${how === 'restart' ? ' The gateway deals the table again within a few seconds.' : ''}`)
        break
      }

      case 'alerts':
        await listAlerts(pool)
        break

      case 'resolve-alert': {
        const id = args[1]
        if (!id || !/^\d+$/.test(id)) { usage(); break }
        await pool.query(`UPDATE alerts SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL`, [id])
        await logAdminAction(pool, 'resolve-alert', 'alert', id)
        console.log('✓ Done.')
        break
      }

      case 'unmatched':
        await listUnmatched(pool)
        break

      case 'resolve-unmatched': {
        const id = Number(args[1])
        if (!id) { usage(); break }
        const who = getArg(args, '--user')
        if (!who) { console.error('--user <telegramId|walletAddress> is required'); process.exit(1) }
        const user = await findUser(who)
        const { rows: dRows } = await pool.query(
          `SELECT * FROM unmatched_deposits WHERE id = $1`,
          [id],
        )
        if (!dRows[0]) { console.error(`Unmatched deposit ${id} not found`); process.exit(1) }
        const dep = dRows[0]
        if (!user) {
          console.error(`No user ${who}`)
          process.exit(1)
        }

        await confirm(
          `Credit unmatched deposit ${id} to user ${user.id}.\n` +
          `  ${user.wallet_address ? `wallet: ${user.wallet_address}` : `telegram_id: ${user.telegram_id}`}  name: ${user.first_name ?? '(none)'}  @${user.username ?? '(none)'}\n` +
          `  amount: ${fmtAmount(BigInt(dep.amount_uatom))}  from: ${dep.from_address}\n` +
          `  txhash: ${dep.txhash}`,
          `confirm-credit-${id}`,
        )
        await resolveUnmatchedDeposit(pool, id, who)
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
  list                                            everything that needs a person
  show game <id>
  resolve-game <id> --settle|--restart|--refund   (also on the admin page, /api/admin)
  alerts
  resolve-alert <id>
  show withdrawal <id> [--rpc-url <url>]
  resolve-withdrawal <id> --landed --txhash <hash> [--rpc-url <url>]
  resolve-withdrawal <id> --did-not-land [--rpc-url <url>]
  unmatched
  resolve-unmatched <id> --user <telegramId|walletAddress>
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
