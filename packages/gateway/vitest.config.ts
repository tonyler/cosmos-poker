import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@poker/auth': fileURLToPath(new URL('../auth/src/index.ts', import.meta.url)),
      '@poker/ledger': fileURLToPath(new URL('../ledger/src/index.ts', import.meta.url)),
      '@poker/table': fileURLToPath(new URL('../table/src/index.ts', import.meta.url)),
    },
  },
  test: {
    globalSetup: './tests/global-setup.ts',
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    fileParallelism: false,
  },
})
