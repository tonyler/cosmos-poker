import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const pkg = (name: string) =>
  fileURLToPath(new URL(`../packages/${name}/src/index.ts`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@poker/ledger':  pkg('ledger'),
      '@poker/chain':   pkg('chain'),
      '@poker/sng':     pkg('sng'),
      '@poker/gateway': pkg('gateway'),
      '@poker/auth':    pkg('auth'),
    },
  },
  test: {
    include: ['scripts/admin.test.ts'],
    globalSetup: ['scripts/admin-global-setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
  },
})
