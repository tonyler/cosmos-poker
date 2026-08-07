import type { FastifyPluginAsync } from 'fastify'
import * as ledger from '@poker/ledger'
import { authenticate, authedRateLimitKey } from '../plugins/auth.js'
import type { Config } from '../config.js'

export const meRoutes: FastifyPluginAsync<{ appConfig: Config }> = async (
  fastify,
  { appConfig },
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

      const [user, balance] = await Promise.all([
        ledger.getUserByTelegramId(BigInt(telegramId)),
        ledger.getBalance(id),
      ])

      // user will always exist — the auth middleware verified it
      return {
        id,
        telegramId,
        memoCode: user!.memo_code,
        balanceUatom: String(balance), // bigint → string; JSON-safe
        depositAddress: appConfig.DEPOSIT_ADDRESS,
      }
    },
  )
}
