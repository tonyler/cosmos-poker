import Fastify, { type FastifyInstance } from 'fastify'
import { Redis } from 'ioredis'
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest'
import * as ledger from '@poker/ledger'
import { faucetRoutes } from '../src/routes/faucet.js'
import { loadConfig } from '../src/config.js'
import { testWallet } from './helpers.js'

describe('testnet faucet proxy', () => {
  let app: FastifyInstance
  let redis: Redis
  let address: string
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    vi.clearAllMocks()
    ledger.init({ connectionString: inject('databaseUrl') })
    redis = new Redis(inject('redisUrl'))
    app = Fastify()
    address = (await testWallet(901)).address
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ txhash: 'ABCDEF123456' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    app.setErrorHandler((_error, _request, reply) => reply.code(400).send({ error: 'Invalid request' }))
    await app.register(faucetRoutes, {
      redis,
      faucetUrl: 'https://faucet.testnet.invalid',
      bech32Prefix: 'cosmos',
      denom: 'uatom',
      creditAmount: 100_000n,
    })
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await app.close()
    await ledger.close()
    const keys = await redis.keys('faucet:proxy:*')
    if (keys.length) await redis.del(...keys)
    await redis.quit()
  })

  const status = () => app.inject({ url: '/api/faucet/status', query: { address } })
  const claim = (recipient = address) => app.inject({
    method: 'POST', url: '/api/faucet/claim', payload: { address: recipient },
  })

  it('only proxies once for simultaneous claims and enforces the wallet cooldown', async () => {
    expect((await status()).json()).toEqual({ eligible: true })
    const responses = await Promise.all([claim(), claim()])
    const success = responses.filter(response => response.statusCode === 200)
    expect(success).toHaveLength(1)
    expect(success[0]!.json()).toMatchObject({ txHash: 'ABCDEF123456', amount: '100000', denom: 'uatom' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((await status()).json()).toEqual({ eligible: false, retryAfterHours: 24 })
    expect((await claim()).statusCode).toBe(429)
  })

  it('rejects invalid addresses and releases the wallet reservation on upstream failure', async () => {
    expect((await claim('invalid')).statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => ({ error: 'upstream error' }),
    })
    expect((await claim()).statusCode).toBe(503)
    expect((await status()).json()).toEqual({ eligible: true })
  })

  it('strictly forbids enabling FAUCET_URL on cosmoshub-4 mainnet', () => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit(1)')
    })
    try {
      expect(() =>
        loadConfig({
          DATABASE_URL: inject('databaseUrl'),
          REDIS_URL: inject('redisUrl'),
          DEPOSIT_ADDRESS: 'cosmos1testdeposit000000000000000000000',
          CHAIN_ID: 'cosmoshub-4',
          FAUCET_URL: 'https://faucet.testnet.invalid',
        }),
      ).toThrow('process.exit(1)')
    } finally {
      mockExit.mockRestore()
    }
  })
})
