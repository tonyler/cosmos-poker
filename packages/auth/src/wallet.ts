import crypto from 'node:crypto'
import { encodeSecp256k1Pubkey, pubkeyToAddress, serializeSignDoc } from '@cosmjs/amino'
import type { StdSignDoc } from '@cosmjs/amino'
import { Secp256k1, Secp256k1Signature, sha256 } from '@cosmjs/crypto'
import { fromBase64, fromBech32, toBase64 } from '@cosmjs/encoding'
import { redis } from './session.js'

/** Signing in with a wallet: the server hands out a one-time message, the
 * wallet signs it off-chain (Keplr's signArbitrary, ADR-36: no transaction,
 * no fee), and the server checks the signature and that the key is the
 * address's. */

const CHALLENGE_TTL_S = 5 * 60
const challengeKey = (address: string) => `wallet-challenge:${address}`

/** Whether `address` is a well-formed bech32 account address with `prefix`. */
export function isWalletAddress(address: string, prefix: string): boolean {
  try {
    const { prefix: p, data } = fromBech32(address)
    return p === prefix && data.length === 20
  } catch {
    return false
  }
}

/** A fresh message for `address` to sign; valid once, for 5 minutes. */
export async function createWalletChallenge(address: string): Promise<string> {
  const message = `Sign in to ATOM Poker\n\n${address}\n\nNonce: ${crypto.randomBytes(16).toString('hex')}`
  await redis().set(challengeKey(address), message, 'EX', CHALLENGE_TTL_S)
  return message
}

/** The message handed to `address`, removed so it can't be used twice. */
export async function takeWalletChallenge(address: string): Promise<string | null> {
  return redis().getdel(challengeKey(address))
}

/** The document a wallet signs for an arbitrary message (ADR-36). */
function adr36SignDoc(signer: string, message: string): StdSignDoc {
  return {
    chain_id: '',
    account_number: '0',
    sequence: '0',
    fee: { gas: '0', amount: [] },
    msgs: [{ type: 'sign/MsgSignData', value: { signer, data: toBase64(new TextEncoder().encode(message)) } }],
    memo: '',
  }
}

/** Whether `signature` (base64) is `address`'s signature of `message`, made
 * with `pubKey` (base64 compressed secp256k1), and that key is the address's. */
export async function verifyWalletSignature(opts: {
  address: string
  pubKey: string
  signature: string
  message: string
  prefix: string
}): Promise<boolean> {
  try {
    const pubKey = fromBase64(opts.pubKey)
    if (pubkeyToAddress(encodeSecp256k1Pubkey(pubKey), opts.prefix) !== opts.address) return false
    const hash = sha256(serializeSignDoc(adr36SignDoc(opts.address, opts.message)))
    return await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(fromBase64(opts.signature)), hash, pubKey)
  } catch {
    return false
  }
}
