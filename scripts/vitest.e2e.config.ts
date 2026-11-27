import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const pkg = (name: string) =>
  fileURLToPath(new URL(`../packages/${name}/src/index.ts`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@poker/chess': pkg('chess'),
      '@poker/chess-match': pkg('chess-match'),
      '@poker/auth':    pkg('auth'),
      '@poker/ledger':  pkg('ledger'),
      '@poker/sng':     pkg('sng'),
      '@poker/table':   pkg('table'),
      '@poker/gateway': pkg('gateway'),
      '@poker/chain':   pkg('chain'),
    },
  },
  test: {
    include: ['scripts/e2e.ts', 'scripts/chess-e2e.ts'],
    globalSetup: ['scripts/e2e-global-setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
  },
})
