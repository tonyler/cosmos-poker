import crypto from 'node:crypto'
import { Secp256k1Wallet } from '@cosmjs/amino'
import { toBase64 } from '@cosmjs/encoding'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'

export const TEST_DEPOSIT_ADDRESS = 'cosmos1testdeposit000000000000000000000'

// ─── App factory ─────────────────────────────────────────────────────────────

/** The real config schema with test values, so new settings get their defaults here too. */
export function makeConfig(databaseUrl: string, redisUrl: string): Config {
  return loadConfig({
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    DEPOSIT_ADDRESS: TEST_DEPOSIT_ADDRESS,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    // In unit tests, SNG registration never fully fills so this URL is never
    // actually called. The e2e suite wires onSngStarted in-process instead.
    GATEWAY_MGMT_URL: 'http://127.0.0.1:4001',
    MIN_WITHDRAWAL_UATOM: '1000000',
    WITHDRAWALS_ENABLED: 'true',
    // RPC_URL intentionally absent: the solvency cron does not start in tests
  })
}

export async function buildTestApp(databaseUrl: string, redisUrl: string): Promise<FastifyInstance> {
  return buildApp(makeConfig(databaseUrl, redisUrl))
}

// ─── Session helper ───────────────────────────────────────────────────────────

/** A test player's wallet: a fixed key per number, so the same number is the
 * same account. Signs like Keplr's signArbitrary (ADR-36). */
export async function testWallet(n: number) {
  const key = crypto.createHash('sha256').update(`poker-test-wallet:${n}`).digest()
  const wallet = await Secp256k1Wallet.fromKey(new Uint8Array(key), 'cosmos')
  const { address } = (await wallet.getAccounts())[0]!
  const signArbitrary = async (message: string) => {
    const { signature } = await wallet.signAmino(address, {
      chain_id: '', account_number: '0', sequence: '0', fee: { gas: '0', amount: [] }, memo: '',
      msgs: [{ type: 'sign/MsgSignData', value: { signer: address, data: toBase64(new TextEncoder().encode(message)) } }],
    })
    return { pubKey: signature.pub_key.value as string, signature: signature.signature }
  }
  return { address, signArbitrary }
}

/** Sign in with test wallet `n` and return the session token; throws if refused. */
export async function login(app: FastifyInstance, n: number): Promise<string> {
  const { address, signArbitrary } = await testWallet(n)
  const challenge = await app.inject({ method: 'POST', url: '/api/session/wallet/challenge', payload: { address } })
  if (challenge.statusCode !== 200) throw new Error(`login failed: ${challenge.statusCode} ${challenge.payload}`)
  const { message } = JSON.parse(challenge.payload) as { message: string }
  const res = await app.inject({ method: 'POST', url: '/api/session/wallet', payload: { address, ...(await signArbitrary(message)) } })
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.statusCode} ${res.payload}`)
  return (JSON.parse(res.payload) as { token: string }).token
}

/** The account test wallet `n` signed in as. */
export async function userOf(n: number) {
  const ledger = await import('@poker/ledger')
  return ledger.getUserByWalletAddress((await testWallet(n)).address)
}
