import { afterEach, describe, it, expect, vi } from 'vitest'
import { SigningStargateClient } from '@cosmjs/stargate'
import { api, type ChainConfig } from '../src/lib/api.js'
import { savedSession, signInWithKeplr, sponsoredBuyIn, type WalletTicket } from '../src/lib/keplr.js'

const config = {
  chainId: 'cosmoshub-4', rpcUrl: 'https://rpc.example.com', denom: 'uatom',
  walletEscrowEnabled: true, walletEscrowAddress: 'cosmos1escrow', walletFeeGranter: 'cosmos1sponsor',
} as ChainConfig

const ticket: WalletTicket = {
  memo: `M${'a'.repeat(32)}`, sender: 'cosmos1player', depositAddress: 'cosmos1escrow', amountUatom: '100',
  expiresAt: new Date(Date.now() + 60_000).toISOString(), chainId: 'cosmoshub-4', denom: 'uatom',
  sponsor: 'cosmos1sponsor', gas: '100000', gasFee: '2500',
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  savedSession.clear()
})

describe('Keplr sign-in', () => {
  it('signs the server challenge and keeps the session', async () => {
    const signArbitrary = vi.fn().mockResolvedValue({ pub_key: { type: 't', value: 'KEY' }, signature: 'SIG' })
    vi.stubGlobal('keplr', { enable: vi.fn(), getKey: async () => ({ bech32Address: 'cosmos1player' }), signArbitrary })
    vi.spyOn(api, 'walletChallenge').mockResolvedValue({ message: 'hello' })
    const session = vi.spyOn(api, 'walletSession').mockResolvedValue({ token: 'TOKEN' })

    await expect(signInWithKeplr(config)).resolves.toBe('TOKEN')
    expect(signArbitrary).toHaveBeenCalledWith('cosmoshub-4', 'cosmos1player', 'hello')
    expect(session).toHaveBeenCalledWith('cosmos1player', 'KEY', 'SIG')
    expect(savedSession.get()).toBe('TOKEN')
  })

  it('says so when Keplr is missing', async () => {
    await expect(signInWithKeplr(config)).rejects.toThrow('Keplr is not installed')
  })
})

describe('sponsored buy-in', () => {
  it('sends nothing when the RPC is on another chain', async () => {
    vi.stubGlobal('keplr', {
      enable: vi.fn(),
      getKey: async () => ({ bech32Address: ticket.sender }),
      getOfflineSignerAuto: async () => ({ getAccounts: vi.fn(), signDirect: vi.fn() }),
    })
    const sendTokens = vi.fn()
    const disconnect = vi.fn()
    vi.spyOn(SigningStargateClient, 'connectWithSigner').mockResolvedValue({
      getChainId: async () => 'other-chain-1', sendTokens, disconnect,
    } as unknown as SigningStargateClient)

    await expect(sponsoredBuyIn(config, ticket, 100n, vi.fn())).rejects.toThrow('Wrong chain')
    expect(sendTokens).not.toHaveBeenCalled()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})
