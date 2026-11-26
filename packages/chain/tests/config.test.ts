import { describe, it, expect, vi } from 'vitest'
import { StargateClient } from '@cosmjs/stargate'
import { loadConfig } from '../src/config.js'
import { connectCosmosHub } from '../src/network.js'

const BASE = {
  DATABASE_URL: 'postgres://localhost/test',
  REDIS_URL: 'redis://localhost',
  DEPOSIT_ADDRESS: 'cosmos1test000000000000000000000000000000',
}

describe('loadConfig', () => {
  it('exits 1 when RPC_URL is missing', () => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit(1)')
    })
    expect(() => loadConfig(BASE)).toThrow('process.exit(1)')
    mockExit.mockRestore()
  })

  it('parses valid config with defaults', () => {
    const cfg = loadConfig({ ...BASE, RPC_URL: 'https://rpc.example.com' })
    expect(cfg.RPC_URL).toBe('https://rpc.example.com')
    expect(cfg).toMatchObject({ CHAIN_ID: 'cosmoshub-4', DENOM: 'uatom', BECH32_PREFIX: 'cosmos' })
    expect(cfg.POLL_INTERVAL_MS).toBe(6_000)
    expect(cfg.WITHDRAWAL_MNEMONIC).toBeUndefined()
  })

  it('rejects an alternate chain ID in the environment', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit(1)') })
    try {
      expect(() => loadConfig({ ...BASE, RPC_URL: 'https://rpc.example.com', CHAIN_ID: 'other-chain-1' }))
        .toThrow('process.exit(1)')
    } finally {
      exit.mockRestore()
    }
  })
})

it('closes the RPC client when the endpoint reports a different chain', async () => {
  const disconnect = vi.fn()
  const client = { getChainId: async () => 'other-chain-1', disconnect }
  const connect = vi.spyOn(StargateClient, 'connect').mockResolvedValue(client as unknown as StargateClient)
  try {
    await expect(connectCosmosHub('https://rpc.example.com')).rejects.toThrow('RPC reported other-chain-1')
    expect(disconnect).toHaveBeenCalledTimes(1)
  } finally {
    connect.mockRestore()
  }
})
