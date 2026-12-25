import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { pingRedis } from '@poker/auth'
import { getWatcherHealth, type WalletPolicy } from '@poker/chain'
import { getLastSolvency } from '../solvency-cron.js'
import { walletReady } from '../wallet.js'

async function getWalletHealth(pool: import('pg').Pool, policy: WalletPolicy) {
  const [ready, cursorRes, alertsRes, pendingGrantsRes] = await Promise.all([
    walletReady(pool, policy),
    pool.query<{
      chain_id: string
      denom: string
      address: string
      sponsor: string
      confirmations: number
      start_height: string
      height: string
      healthy_at: Date | null
      fee_available_uatom: string | null
      fee_min_reserve_uatom: string | null
      fee_warn_uatom: string | null
      fee_updated_at: Date | null
    }>(
      `SELECT chain_id, denom, address, sponsor, confirmations, start_height::text, height::text, healthy_at,
              fee_available_uatom::text, fee_min_reserve_uatom::text, fee_warn_uatom::text, fee_updated_at
       FROM wallet_cursor LIMIT 1`,
    ),
    pool.query<{ reason: string; created_at: Date }>(
      `SELECT reason, created_at FROM alerts
       WHERE reason IN ('wallet_fee_low','wallet_fee_reserve_low','wallet_worker_paused')
         AND resolved_at IS NULL
       ORDER BY created_at DESC`,
    ),
    pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM wallet_feegrants WHERE status = 'pending'`,
    ),
  ])
  const c = cursorRes.rows[0]
  const gasFee = BigInt(policy.gasFee)
  const available = c?.fee_available_uatom != null ? BigInt(c.fee_available_uatom) : null
  return {
    enabled: true,
    ready,
    cursor: c
      ? {
          chainId: c.chain_id,
          denom: c.denom,
          address: c.address,
          sponsor: c.sponsor,
          confirmations: c.confirmations,
          startHeight: Number(c.start_height),
          height: Number(c.height),
          healthyAt: c.healthy_at,
        }
      : null,
    feeReserve: {
      availableUatom: c?.fee_available_uatom ?? null,
      minReserveUatom: c?.fee_min_reserve_uatom ?? null,
      warnUatom: c?.fee_warn_uatom ?? null,
      remainingTxs: available !== null ? String(available / gasFee) : null,
      updatedAt: c?.fee_updated_at ?? null,
      lowWarning: alertsRes.rows.some((a) => a.reason === 'wallet_fee_low'),
      reserveExhausted: alertsRes.rows.some((a) => a.reason === 'wallet_fee_reserve_low'),
      workerPaused: alertsRes.rows.some((a) => a.reason === 'wallet_worker_paused'),
    },
    pendingFeegrants: Number(pendingGrantsRes.rows[0]?.count ?? 0),
  }
}

export const healthRoutes: FastifyPluginAsync<{ pool: import('pg').Pool; wallet?: WalletPolicy }> = async (
  fastify,
  { pool, wallet },
) => {
  /** Liveness only: the process is serving requests. */
  fastify.get('/health/live', async () => ({ ok: true }))

  /**
   * Readiness: verifies Postgres + Redis are reachable. Returns 503 if either is down.
   * Also reports the wallet escrow cursor & fee reserve (when enabled) or legacy watcher status.
   */
  const readiness = async (_request: unknown, reply: { status(code: number): { send(body: unknown): unknown } }) => {
    const checks = await Promise.allSettled([
      ledger.ping().then(() => ({ name: 'postgres', ok: true })),
      pingRedis().then(() => ({ name: 'redis', ok: true })),
    ])

    const results = checks.map((c, i) =>
      c.status === 'fulfilled'
        ? c.value
        : { name: ['postgres', 'redis'][i], ok: false, error: String((c.reason as Error).message) },
    )

    const allOk = results.every((r) => r.ok)
    // Informational: chain services are optional, so the watcher/wallet worker never fails readiness.
    const watcher = allOk && !wallet ? await getWatcherHealth(pool).catch(() => null) : null
    const walletHealth = allOk && wallet ? await getWalletHealth(pool, wallet).catch(() => null) : null
    return reply
      .status(allOk ? 200 : 503)
      .send({ ok: allOk, checks: results, solvency: getLastSolvency(), watcher, wallet: walletHealth })
  }
  fastify.get('/health', readiness)
  fastify.get('/health/deep', readiness)
}
