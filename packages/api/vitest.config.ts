import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@poker/chess': fileURLToPath(new URL('../chess/src/index.ts', import.meta.url)),
      '@poker/chess-match': fileURLToPath(new URL('../chess-match/src/index.ts', import.meta.url)),
      '@poker/ledger': fileURLToPath(new URL('../ledger/src/index.ts', import.meta.url)),
      '@poker/auth': fileURLToPath(new URL('../auth/src/index.ts', import.meta.url)),
      '@poker/chain': fileURLToPath(new URL('../chain/src/index.ts', import.meta.url)),
      '@poker/sng': fileURLToPath(new URL('../sng/src/index.ts', import.meta.url)),
    },
  },
  test: {
    globalSetup: './tests/global-setup.ts',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    pool: 'forks',
  },
})
