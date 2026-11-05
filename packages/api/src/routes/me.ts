import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'
import type { Config } from '../config.js'

export const meRoutes: FastifyPluginAsync<{ appConfig: Config; pool: import('pg').Pool }> = async (
  fastify,
  { appConfig, pool },
) => {
  fastify.get(
    '/api/me',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey },
      },
    },
    async (request) => {
      const { id, telegramId } = request.user!

      const [user, balance, available, withdrawable, activeGame] = await Promise.all([
        ledger.getUserByTelegramId(BigInt(telegramId)),
        ledger.getBalance(id),
        ledger.getAvailableBalance(id),
        ledger.getWithdrawableBalance(id),
        pool.query<{ sng_id: string }>(
          `SELECT r.sng_id FROM sng_registrations r
           JOIN sngs s ON s.id = r.sng_id
           JOIN room_registry rr ON rr.sng_id = s.id::text
           WHERE r.user_id = $1 AND r.unregistered_at IS NULL
             AND (s.status = 'starting' OR (s.status = 'running' AND r.finish_place IS NULL))
             AND rr.status = 'running'
           ORDER BY r.registered_at DESC LIMIT 1`,
          [id],
        ).then(res => res.rows[0]?.sng_id ?? null),
      ])

      // user will always exist — the auth middleware verified it
      return {
        id,
        telegramId,
        memoCode: user!.memo_code,
        firstName: user!.first_name,
        username: user!.username,
        balanceUatom: String(balance), // bigint → string; JSON-safe
        availableBalanceUatom: String(available),
        // Cash only: the welcome bonus, and winnings paid from it, can be played but not withdrawn.
        withdrawableUatom: String(withdrawable),
        withdrawalsEnabled: appConfig.WITHDRAWALS_ENABLED,
        depositAddress: appConfig.DEPOSIT_ADDRESS,
        isAdmin: appConfig.ADMIN_TELEGRAM_ID
          ? String(telegramId) === appConfig.ADMIN_TELEGRAM_ID
          : false,
        activeGameId: activeGame,  // tableId/sngId if user is in a running game, else null
      }
    },
  )
}
