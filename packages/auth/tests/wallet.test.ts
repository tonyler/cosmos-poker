import { describe, expect, it } from 'vitest'
import { Secp256k1HdWallet } from '@cosmjs/amino'
import { toBase64 } from '@cosmjs/encoding'
import { isWalletAddress, verifyWalletSignature } from '../src/wallet.js'

/** Sign like Keplr's signArbitrary: ADR-36, an amino sign doc with no chain or fee. */
async function signArbitrary(wallet: Secp256k1HdWallet, address: string, message: string) {
  const doc = {
    chain_id: '', account_number: '0', sequence: '0', fee: { gas: '0', amount: [] }, memo: '',
    msgs: [{ type: 'sign/MsgSignData', value: { signer: address, data: toBase64(new TextEncoder().encode(message)) } }],
  }
  const { signature } = await wallet.signAmino(address, doc)
  return { pubKey: signature.pub_key.value as string, signature: signature.signature }
}

describe('wallet sign-in', () => {
  it('accepts the wallet’s signature of the message, and nothing else', async () => {
    const wallet = await Secp256k1HdWallet.generate(12, { prefix: 'cosmos' })
    const [{ address }] = await wallet.getAccounts()
    const message = 'Sign in to ATOM Poker\n\nnonce 1'
    const signed = await signArbitrary(wallet, address, message)
    const check = (o: Partial<Parameters<typeof verifyWalletSignature>[0]>) =>
      verifyWalletSignature({ address, message, prefix: 'cosmos', ...signed, ...o })

    expect(await check({})).toBe(true)
    expect(await check({ message: message + ' ' })).toBe(false)

    // Another wallet's key or signature doesn't pass for this address.
    const other = await Secp256k1HdWallet.generate(12, { prefix: 'cosmos' })
    const [{ address: otherAddress }] = await other.getAccounts()
    const otherSigned = await signArbitrary(other, otherAddress, message)
    expect(await check({ pubKey: otherSigned.pubKey, signature: otherSigned.signature })).toBe(false)
    expect(await check({ address: otherAddress })).toBe(false)
    expect(await check({ signature: 'garbage' })).toBe(false)
  })

  it('checks addresses', () => {
    expect(isWalletAddress('cosmos1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5lzv7xu', 'cosmos')).toBe(true)
    expect(isWalletAddress('cosmos1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5lzv7xu', 'osmo')).toBe(false)
    expect(isWalletAddress('cosmos1notanaddress', 'cosmos')).toBe(false)
  })
})
