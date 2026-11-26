/**
 * A fake user's wallet: a fixed key per user id, so "alice" is the same
 * cosmos1… account every run. Signs the sign-in challenge exactly as Keplr's
 * signArbitrary does (ADR-36), through the real /api/session/wallet flow.
 */
import crypto from 'node:crypto'
import { Secp256k1Wallet, type StdSignDoc } from '@cosmjs/amino'
import type { FakeUser } from './users.js'

const PREFIX = process.env.BECH32_PREFIX ?? 'cosmos'

function walletFor(user: FakeUser): Promise<Secp256k1Wallet> {
  const key = crypto.createHash('sha256').update(`poker-sandbox-wallet:${user.id}`).digest()
  return Secp256k1Wallet.fromKey(new Uint8Array(key), PREFIX)
}

export async function addressOf(user: FakeUser): Promise<string> {
  const [account] = await (await walletFor(user)).getAccounts()
  return account!.address
}

function adr36(signer: string, message: string): StdSignDoc {
  return {
    chain_id: '', account_number: '0', sequence: '0', fee: { gas: '0', amount: [] }, memo: '',
    msgs: [{ type: 'sign/MsgSignData', value: { signer, data: Buffer.from(message).toString('base64') } }],
  }
}

type Http = (method: string, path: string, body?: unknown) => Promise<{ ok: boolean; status: number; data: unknown }>

/** Sign in as `user` with its wallet; the first sign-in creates the account. */
export async function walletLogin(http: Http, user: FakeUser): Promise<{ token: string; expiresAt?: string; address: string }> {
  const wallet = await walletFor(user)
  const { address } = (await wallet.getAccounts())[0]!
  const challenge = await http('POST', '/api/session/wallet/challenge', { address })
  if (!challenge.ok) throw new Error(`challenge for ${user.first_name} failed: ${challenge.status} ${JSON.stringify(challenge.data)}`)
  const { message } = challenge.data as { message: string }
  const { signature } = await wallet.signAmino(address, adr36(address, message))
  const r = await http('POST', '/api/session/wallet', { address, pubKey: signature.pub_key.value, signature: signature.signature })
  if (!r.ok) throw new Error(`sign-in as ${user.first_name} failed: ${r.status} ${JSON.stringify(r.data)}`)
  const { token, expiresAt } = r.data as { token: string; expiresAt?: string }
  return { token, expiresAt, address }
}
