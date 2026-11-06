import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import * as ledger from '@poker/ledger'
import { buildTestApp, login, makeInitData, signInitData, TEST_BOT_TOKEN } from './helpers.js'

let app: FastifyInstance
let tid = 200_000 // unique per-test telegram ids
const nextTid = () => tid++

beforeAll(async () => {
  app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
})
afterAll(() => app.close())

describe('POST /api/session', () => {
  it('creates a user and returns a session token', async () => {
    const id = nextTid()
    const res = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData: makeInitData(id) },
    })

    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.token).toBeTruthy()
    expect(body.expiresAt).toBeTruthy()
    expect(body.user.id).toBeTruthy()
    expect(body.user.memoCode).toHaveLength(6)
  })

  it('second login with same telegram id reuses the same user and memo_code', async () => {
    const id = nextTid()

    const r1 = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData: makeInitData(id) },
    })
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData: makeInitData(id) },
    })

    const b1 = JSON.parse(r1.payload)
    const b2 = JSON.parse(r2.payload)

    expect(r1.statusCode).toBe(200)
    expect(r2.statusCode).toBe(200)
    // Same user, same memo_code — no duplicate row created
    expect(b2.user.id).toBe(b1.user.id)
    expect(b2.user.memoCode).toBe(b1.user.memoCode)
    // Different session tokens
    expect(b2.token).not.toBe(b1.token)

    const user = await ledger.getUserByTelegramId(BigInt(id))
    // A new player starts with nothing: there is no sign-up bonus.
    expect(await ledger.getBalance(user!.id)).toBe(0n)
  })

  it('tampered initData returns 401 with a GENERIC message — no failure reason leaked', async () => {
    const tampered = makeInitData(nextTid()) + '&tampered=1'
    const res = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData: tampered },
    })

    expect(res.statusCode).toBe(401)
    const body = JSON.parse(res.payload)
    // Must not leak which check failed
    expect(body.error).not.toMatch(/bad_hash|expired|malformed|no_user/)
    expect(body).not.toHaveProperty('reason')
  })

  it('completely invalid initData returns 401 generically', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData: 'garbage' },
    })
    expect(res.statusCode).toBe(401)
    const body = JSON.parse(res.payload)
    expect(body.error).not.toMatch(/bad_hash|expired|malformed|no_user/)
  })

  it('stale auth_date returns 401', async () => {
    const oldTs = Math.floor(Date.now() / 1000) - 7200
    const initData = signInitData({
      auth_date: String(oldTs),
      user: JSON.stringify({ id: nextTid(), first_name: 'Old' }),
    }, TEST_BOT_TOKEN)
    const res = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData },
    })
    expect(res.statusCode).toBe(401)
  })

  it('missing body returns 400', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/session', payload: {} })
    expect(res.statusCode).toBe(400)
  })
})

describe('DELETE /api/session', () => {
  it('revokes the current session; reusing the token returns 401', async () => {
    const token = await login(app, nextTid())

    const del = await app.inject({
      method: 'DELETE',
      url: '/api/session',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(del.statusCode).toBe(204)

    // Token is now invalid
    const reuse = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(reuse.statusCode).toBe(401)
  })

  it('returns 401 without a token', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/api/session' })
    expect(res.statusCode).toBe(401)
  })
})

describe('wallet sign-in (Keplr)', () => {
  async function keplr() {
    const { Secp256k1HdWallet } = await import('@cosmjs/amino')
    const { toBase64 } = await import('@cosmjs/encoding')
    const wallet = await Secp256k1HdWallet.generate(12, { prefix: 'cosmos' })
    const [{ address }] = await wallet.getAccounts()
    /** Keplr's signArbitrary (ADR-36). */
    const signArbitrary = async (message: string) => {
      const { signature } = await wallet.signAmino(address, {
        chain_id: '', account_number: '0', sequence: '0', fee: { gas: '0', amount: [] }, memo: '',
        msgs: [{ type: 'sign/MsgSignData', value: { signer: address, data: toBase64(new TextEncoder().encode(message)) } }],
      })
      return { pubKey: signature.pub_key.value as string, signature: signature.signature }
    }
    return { address, signArbitrary }
  }
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload })

  it('signs in with a signed challenge: the wallet is the account, starting at 0', async () => {
    const { address, signArbitrary } = await keplr()
    const { message } = JSON.parse((await post('/api/session/wallet/challenge', { address })).payload)
    const res = await post('/api/session/wallet', { address, ...(await signArbitrary(message)) })
    expect(res.statusCode).toBe(200)
    const { token } = JSON.parse(res.payload)

    const me = JSON.parse((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })).payload)
    expect(me).toMatchObject({ walletAddress: address, telegramId: null, balanceUatom: '0' })

    // Signing in again finds the same account.
    const again = JSON.parse((await post('/api/session/wallet/challenge', { address })).payload)
    const second = JSON.parse((await post('/api/session/wallet', { address, ...(await signArbitrary(again.message)) })).payload)
    expect(second.user.id).toBe(JSON.parse(res.payload).user.id)
  })

  it('refuses a reused challenge, another wallet’s signature, and bad addresses', async () => {
    const { address, signArbitrary } = await keplr()
    const { message } = JSON.parse((await post('/api/session/wallet/challenge', { address })).payload)
    const signed = await signArbitrary(message)
    expect((await post('/api/session/wallet', { address, ...signed })).statusCode).toBe(200)
    expect((await post('/api/session/wallet', { address, ...signed })).statusCode).toBe(401)

    const thief = await keplr()
    const fresh = JSON.parse((await post('/api/session/wallet/challenge', { address })).payload)
    expect((await post('/api/session/wallet', { address, ...(await thief.signArbitrary(fresh.message)) })).statusCode).toBe(401)

    expect((await post('/api/session/wallet/challenge', { address: 'cosmos1nope' })).statusCode).toBe(400)
  })

  it('publishes the chain for Keplr', async () => {
    const config = JSON.parse((await app.inject({ method: 'GET', url: '/api/config' })).payload)
    expect(config).toMatchObject({ chainId: 'cosmoshub-4', bech32Prefix: 'cosmos', denom: 'uatom' })
  })
})
