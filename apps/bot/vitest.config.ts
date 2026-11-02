import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  test: {
    globalSetup: './tests/global-setup.ts',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    pool: 'forks',
  },
  resolve: {
    alias: {
      '@poker/ledger': path.resolve('../../packages/ledger/src/index.ts'),
      '@poker/sng': path.resolve('../../packages/sng/src/index.ts'),
      '@poker/auth': path.resolve('../../packages/auth/src/index.ts'),
    },
  },
})
