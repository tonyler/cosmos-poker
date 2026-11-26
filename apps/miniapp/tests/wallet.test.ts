import { afterEach, describe, it, expect, vi } from 'vitest'
import { SigningStargateClient } from '@cosmjs/stargate'
import { atomToUatom } from '../src/screens/Wallet.js'
import { depositWithKeplr, signInWithKeplr } from '../src/lib/keplr.js'

describe('atomToUatom', () => {
  it('converts whole ATOM to uatom', () => {
    expect(atomToUatom('1')).toBe(1_000_000n)
    expect(atomToUatom('10')).toBe(10_000_000n)
  })

  it('converts fractional ATOM without float rounding error', () => {
    // 0.1 * 1_000_000 in float = 100000.00000000001 — BigInt path is exact
    expect(atomToUatom('0.1')).toBe(100_000n)
    expect(atomToUatom('1.5')).toBe(1_500_000n)
    expect(atomToUatom('0.000001')).toBe(1n)
  })

  it('truncates sub-uatom precision', () => {
    expect(atomToUatom('0.0000001')).toBe(0n)
    expect(atomToUatom('1.1234567')).toBe(1_123_456n)
  })

  it('returns null for invalid input', () => {
    expect(atomToUatom('')).toBeNull()
    expect(atomToUatom('abc')).toBeNull()
    expect(atomToUatom('1.2.3')).toBeNull()
  })

  it('handles large amounts without overflow', () => {
    expect(atomToUatom('1000000')).toBe(1_000_000_000_000n)
  })
})

describe('Cosmos Hub wallet', () => {
  const config = {
    chainId: 'cosmoshub-4',
    rpcUrl: 'https://rpc.example.com',
    bech32Prefix: 'cosmos',
    denom: 'uatom',
    depositAddress: 'cosmos1destination',
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('rejects a different chain before prompting Keplr', async () => {
    const enable = vi.fn()
    vi.stubGlobal('keplr', { enable })
    const otherChain = { ...config, chainId: 'other-chain-1' }

    await expect(signInWithKeplr(otherChain)).rejects.toThrow('requires Cosmos Hub mainnet')
    await expect(depositWithKeplr(otherChain, 'cosmos1player', 100n, 'MEMO')).rejects.toThrow('requires Cosmos Hub mainnet')
    expect(enable).not.toHaveBeenCalled()
  })

  it('checks RPC identity before submitting a deposit', async () => {
    vi.stubGlobal('keplr', { enable: vi.fn(), getOfflineSignerAuto: vi.fn() })
    const sendTokens = vi.fn()
    const disconnect = vi.fn()
    vi.spyOn(SigningStargateClient, 'connectWithSigner').mockResolvedValue({
      getChainId: async () => 'other-chain-1', sendTokens, disconnect,
    } as unknown as SigningStargateClient)

    await expect(depositWithKeplr(config, 'cosmos1player', 100n, 'MEMO')).rejects.toThrow('Deposit RPC must point to Cosmos Hub mainnet')
    expect(sendTokens).not.toHaveBeenCalled()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('supplies a Cosmos Hub gas price for automatic estimation', async () => {
    const signer = {}
    vi.stubGlobal('keplr', { enable: vi.fn(), getOfflineSignerAuto: vi.fn().mockResolvedValue(signer) })
    const sendTokens = vi.fn().mockResolvedValue({ code: 0, transactionHash: 'HASH' })
    const connect = vi.spyOn(SigningStargateClient, 'connectWithSigner').mockResolvedValue({
      getChainId: async () => 'cosmoshub-4', sendTokens, disconnect: vi.fn(),
    } as unknown as SigningStargateClient)

    await expect(depositWithKeplr(config, 'cosmos1player', 100n, 'MEMO')).resolves.toBe('HASH')
    expect(connect.mock.calls[0]?.[2]?.gasPrice?.toString()).toBe('0.025uatom')
    expect(sendTokens).toHaveBeenCalledWith('cosmos1player', config.depositAddress, [{ denom: 'uatom', amount: '100' }], 'auto', 'MEMO')
  })
})
