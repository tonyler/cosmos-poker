import { createHash } from 'node:crypto'
import { isWalletAddress } from '@poker/auth'
import * as ledger from '@poker/ledger'
import type { FastifyPluginAsync } from 'fastify'
import type { Redis } from 'ioredis'
import { z } from 'zod'

const DAY = 86_400
const IP_LIMIT = 3
const FAUCET_LIMIT = 50

interface FaucetOptions {
  redis: Redis
  /** External faucet URL to proxy claims to (e.g. https://testnet-faucet.chihuahua.wtf) */
  faucetUrl: string
  bech32Prefix: string
  denom: string
  /** Amount the external faucet sends (for ledger credit). */
  creditAmount: bigint
}

// ponytail: proxy to chain's native testnet faucet, credit our ledger on success
export const faucetRoutes: FastifyPluginAsync<FaucetOptions> = async (fastify, { redis, faucetUrl, bech32Prefix, denom, creditAmount }) => {
  const KEY = 'faucet:proxy'

  const recipient = z.object({
    address: z.string().min(30).max(80).refine(a => isWalletAddress(a, bech32Prefix), 'Invalid wallet address'),
  })

  const reserveScript = `
    if redis.call('EXISTS', KEYS[1]) == 1 then return 'wallet' end
    if tonumber(redis.call('GET', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return 'ip' end
    if tonumber(redis.call('GET', KEYS[3]) or '0') >= tonumber(ARGV[3]) then return 'faucet' end
    redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
    for i = 2, 3 do
      if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIRE', KEYS[i], ARGV[1]) end
    end
    return 'ok'
  `

  fastify.get('/api/faucet/status', async (request, reply) => {
    const { address } = recipient.parse(request.query)
    const ttl = await redis.ttl(`${KEY}:wallet:${address}`)
    reply.header('Cache-Control', 'no-store')
    return ttl >= 0
      ? { eligible: false, retryAfterHours: Math.max(1, Math.ceil(ttl / 3600)) }
      : { eligible: true }
  })

  fastify.post('/api/faucet/claim', {
    bodyLimit: 1024,
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { address } = recipient.parse(request.body)
    const walletKey = `${KEY}:wallet:${address}`
    const ipHash = createHash('sha256').update(request.ip).digest('hex')

    const reserved = await redis.eval(
      reserveScript, 3,
      walletKey, `${KEY}:ip:${ipHash}`, `${KEY}:total`,
      DAY, IP_LIMIT, FAUCET_LIMIT,
    )
    if (reserved !== 'ok') {
      const error = reserved === 'wallet' ? 'This wallet can claim once every 24 hours.'
        : reserved === 'ip' ? 'Your network has reached its daily faucet limit.'
        : 'The faucet has reached its daily limit. Try again later.'
      return reply.code(429).send({ error })
    }

    try {
      const res = await fetch(`${faucetUrl}/api/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Faucet request failed' })) as { error?: string }
        // Release the wallet reservation on upstream failure
        await redis.del(walletKey)
        return reply.code(res.status >= 500 ? 503 : 400).send({ error: body.error ?? 'Faucet request failed' })
      }
      const { txhash } = await res.json() as { txhash: string }

      // Credit the internal ledger so balance check passes
      const user = await ledger.getUserByWalletAddress(address)
      if (user) {
        const houseId = await ledger.getHouseUserId()
        await ledger.post([
          { user_id: user.id, amount_uatom: creditAmount, reason: 'deposit', ref_type: 'txhash', ref_id: txhash, idempotency_key: `faucet:${txhash}` },
          { user_id: houseId, amount_uatom: -creditAmount, reason: 'deposit', ref_type: 'txhash', ref_id: txhash, idempotency_key: `faucet:${txhash}:house` },
        ])
      }
      return { txHash: txhash, amount: String(creditAmount), denom }
    } catch (e) {
      await redis.del(walletKey)
      request.log.error({ err: e }, 'Faucet proxy failed')
      return reply.code(503).send({ error: 'Faucet is temporarily unavailable. Try again shortly.' })
    }
  })
}
