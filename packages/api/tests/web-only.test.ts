import { afterAll, beforeAll, expect, it } from 'vitest'
import { inject } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { makeConfig, makeInitData } from './helpers.js'

// No TELEGRAM_BOT_TOKEN: the app runs in a browser with Keplr only.
let app: FastifyInstance
beforeAll(async () => {
  app = await buildApp({ ...makeConfig(inject('databaseUrl'), inject('redisUrl')), TELEGRAM_BOT_TOKEN: undefined })
})
afterAll(() => app.close())

it('without a Telegram bot token, Telegram sign-in is off and Keplr sign-in works', async () => {
  const telegram = await app.inject({ method: 'POST', url: '/api/session', payload: { initData: makeInitData(900_001) } })
  expect(telegram.statusCode).toBe(404)

  const { Secp256k1HdWallet } = await import('@cosmjs/amino')
  const { toBase64 } = await import('@cosmjs/encoding')
  const wallet = await Secp256k1HdWallet.generate(12, { prefix: 'cosmos' })
  const [{ address }] = await wallet.getAccounts()
  const challenge = await app.inject({ method: 'POST', url: '/api/session/wallet/challenge', payload: { address } })
  const { message } = JSON.parse(challenge.payload)
  const { signature } = await wallet.signAmino(address, {
    chain_id: '', account_number: '0', sequence: '0', fee: { gas: '0', amount: [] }, memo: '',
    msgs: [{ type: 'sign/MsgSignData', value: { signer: address, data: toBase64(new TextEncoder().encode(message)) } }],
  })
  const res = await app.inject({
    method: 'POST', url: '/api/session/wallet',
    payload: { address, pubKey: signature.pub_key.value, signature: signature.signature },
  })
  expect(res.statusCode).toBe(200)
})
