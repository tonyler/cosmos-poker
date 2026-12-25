import type { Pool } from 'pg'
import { walletReady } from '../wallet.js'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import * as ledger from '@poker/ledger'
import { createSession, createWalletChallenge, isWalletAddress, revokeSession, takeWalletChallenge, verifyWalletSignature } from '@poker/auth'
import { authenticate } from '../plugins/auth.js'
import type { Config } from '../config.js'

export const sessionRoutes: FastifyPluginAsync<{ appConfig: Config; pool?: Pool }> = async (
  fastify,
  { appConfig, pool },
) => {
  // ── Keplr wallet sign-in ──────────────────────────────────────────────────

  /** GET /api/config — what the web app needs before signing in: the chain
   * for Keplr, and where deposits go. */
  fastify.get(
    '/api/config',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: { ip: string }) => `config:${req.ip}` } } },
    async () => ({
      walletEscrowEnabled: !!pool && await walletReady(pool, appConfig.walletPolicy),
      walletEscrowAddress: appConfig.walletPolicy?.address,
      walletFeeGranter: appConfig.walletPolicy?.sponsor,
      chainId: appConfig.CHAIN_ID,
      rpcUrl: appConfig.RPC_URL ?? null,
      bech32Prefix: appConfig.BECH32_PREFIX,
      denom: appConfig.DENOM,
      // ponytail: derive display name from denom if not explicitly set (uatom→ATOM, uhuahua→HUAHUA)
      coinDenom: appConfig.COIN_DENOM ?? appConfig.DENOM.replace(/^u/, '').toUpperCase(),
      chainName: appConfig.CHAIN_NAME ?? appConfig.CHAIN_ID,
      depositAddress: appConfig.DEPOSIT_ADDRESS,
      withdrawalFeeUatom: appConfig.walletPolicy ? 0 : appConfig.WITHDRAWAL_FEE_UATOM,
    }),
  )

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
          keyGenerator: (req) => `sess:${req.ip}`,
        },
      },
    },
    async (request, reply) => {
      await revokeSession(request.sessionToken!)
      return reply.status(204).send()
    },
  )
}
