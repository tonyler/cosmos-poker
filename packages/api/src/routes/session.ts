import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import * as ledger from '@poker/ledger'
import { createSession, createWalletChallenge, isWalletAddress, revokeSession, takeWalletChallenge, verifyInitData, verifyWalletSignature } from '@poker/auth'
import { authenticate } from '../plugins/auth.js'
import type { Config } from '../config.js'

const bodySchema = z.object({
  initData: z.string().min(1),
})

/** The Telegram account a login is for, read before verification. A forged id
 * only spends its own budget, and verification still rejects it. */
export function loginRateLimitKey(req: { body?: unknown; ip: string }): string {
  const initData = (req.body as { initData?: unknown } | undefined)?.initData
  if (typeof initData === 'string') {
    try {
      const user = JSON.parse(new URLSearchParams(initData).get('user') ?? '') as { id?: unknown }
      if (typeof user.id === 'number' || typeof user.id === 'string') return `tg:${user.id}`
    } catch {
      // fall through to the address
    }
  }
  return `ip:${req.ip}`
}

export const sessionRoutes: FastifyPluginAsync<{ appConfig: Config }> = async (
  fastify,
  { appConfig },
) => {
  /**
   * POST /api/session — verify Telegram initData, upsert user, issue session token.
   * Rate-limited to 10 req/min per Telegram account. Not per IP: behind nginx
   * every request comes from the same address, and a tournament start sends
   * everyone in at once.
   * The 401 reason is logged server-side only — never echoed to the client.
   */
  fastify.post(
    '/api/session',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          // After body parsing, so the key can read initData.
          hook: 'preHandler',
          keyGenerator: loginRateLimitKey,
        },
      },
    },
    async (request, reply) => {
      if (!appConfig.TELEGRAM_BOT_TOKEN) return reply.status(404).send({ error: 'Telegram sign-in is off' })
      const { initData } = bodySchema.parse(request.body)

      const result = verifyInitData(initData, appConfig.TELEGRAM_BOT_TOKEN)
      if (!result.ok) {
        // Log the real reason; send a generic message so clients can't enumerate checks
        request.log.warn({ reason: result.reason }, 'initData verification failed')
        return reply.status(401).send({ error: 'Authentication failed' })
      }

      // Upsert: read first, create on first login. Race is safe: createUser
      // has a UNIQUE constraint on telegram_id and we retry on memo_code collision.
      let user = await ledger.getUserByTelegramId(BigInt(result.user.id))
      if (!user) {
        try {
          user = await ledger.createUser(BigInt(result.user.id))
        } catch (e: any) {
          if (e.code === '23505') {
            // Lost race with a concurrent first-login request
            user = await ledger.getUserByTelegramId(BigInt(result.user.id))
          }
          if (!user) throw e
        }
      }

      const session = await createSession(user.id)

      // Store display name from verified initData (fire-and-forget)
      void ledger.setDisplayName(user.id, result.user.firstName ?? null, result.user.username ?? null, result.user.photoUrl ?? null)

      return {
        token: session.token,
        expiresAt: session.expiresAt,
        user: { id: user.id, memoCode: user.memo_code },
      }
    },
  )

  // ── Keplr: sign in with a wallet (the web app, outside Telegram) ─────────

  /** GET /api/config — what the web app needs before signing in: the chain
   * for Keplr, and where deposits go. */
  fastify.get('/api/config', async () => ({
    chainId: appConfig.CHAIN_ID,
    rpcUrl: appConfig.RPC_URL ?? null,
    bech32Prefix: appConfig.BECH32_PREFIX,
    denom: 'uatom',
    depositAddress: appConfig.DEPOSIT_ADDRESS,
  }))

  const walletBody = z.object({ address: z.string().max(100) })
  const walletRateLimit = {
    max: 10,
    timeWindow: '1 minute',
    hook: 'preHandler' as const,
    keyGenerator: (req: { body?: unknown; ip: string }) => `wallet:${(req.body as { address?: unknown } | undefined)?.address ?? req.ip}`,
  }

  /** POST /api/session/wallet/challenge — a one-time message for the wallet to sign. */
  fastify.post('/api/session/wallet/challenge', { config: { rateLimit: walletRateLimit } }, async (request, reply) => {
    const { address } = walletBody.parse(request.body)
    if (!isWalletAddress(address, appConfig.BECH32_PREFIX)) return reply.status(400).send({ error: 'Not a valid address' })
    return { message: await createWalletChallenge(address) }
  })

  /**
   * POST /api/session/wallet — sign in with the wallet's signature of the
   * challenge (Keplr signArbitrary). The wallet's address is the account;
   * the first sign-in creates it.
   */
  fastify.post('/api/session/wallet', { config: { rateLimit: walletRateLimit } }, async (request, reply) => {
    const { address, pubKey, signature } = walletBody.extend({ pubKey: z.string().max(200), signature: z.string().max(200) }).parse(request.body)
    const message = await takeWalletChallenge(address)
    if (!message || !(await verifyWalletSignature({ address, pubKey, signature, message, prefix: appConfig.BECH32_PREFIX }))) {
      return reply.status(401).send({ error: 'Authentication failed' })
    }
    let user = await ledger.getUserByWalletAddress(address)
    if (!user) {
      try {
        user = await ledger.createWalletUser(address)
      } catch (e: any) {
        if (e.code === '23505') user = await ledger.getUserByWalletAddress(address) // lost a race with itself
        if (!user) throw e
      }
    }
    const session = await createSession(user.id)
    return { token: session.token, expiresAt: session.expiresAt, user: { id: user.id, memoCode: user.memo_code } }
  })

  /**
   * DELETE /api/session — revoke the caller's current session.
   */
  fastify.delete(
    '/api/session',
    {
      preHandler: [authenticate],
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (req) => `sess:${req.headers.authorization?.slice(7) ?? req.ip}`,
        },
      },
    },
    async (request, reply) => {
      await revokeSession(request.sessionToken!)
      return reply.status(204).send()
    },
  )
}
