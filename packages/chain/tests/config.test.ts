import { describe, it, expect, vi } from 'vitest'
import { loadConfig } from '../src/config.js'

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
    expect(cfg.POLL_INTERVAL_MS).toBe(60_000)
    expect(cfg.WITHDRAWAL_MNEMONIC).toBeUndefined()
  })
})
