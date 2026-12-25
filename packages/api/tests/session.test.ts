import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import * as ledger from '@poker/ledger'
import { buildTestApp, login } from './helpers.js'

let app: FastifyInstance
let tid = 200_000 // unique per-test telegram ids
const nextTid = () => tid++

beforeAll(async () => {
  app = await buildTestApp(inject('databaseUrl'), inject('redisUrl'))
})
afterAll(() => app.close())

it('the Telegram sign-in route is gone', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/session', payload: { initData: 'user=%7B%22id%22%3A1%7D&hash=x' } })
  expect(res.statusCode).toBe(404)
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
    expect(me).toMatchObject({ walletAddress: address, telegramId: null, activeGameId: null, activeChessMatchId: null })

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
