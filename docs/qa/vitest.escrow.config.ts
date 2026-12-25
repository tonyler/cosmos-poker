import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@poker/ledger': fileURLToPath(new URL('../../packages/ledger/src/index.ts', import.meta.url)),
      '@poker/auth': fileURLToPath(new URL('../../packages/auth/src/index.ts', import.meta.url)),
      '@poker/chain': fileURLToPath(new URL('../../packages/chain/src/index.ts', import.meta.url)),
      '@poker/chess': fileURLToPath(new URL('../../packages/chess/src/index.ts', import.meta.url)),
      '@poker/chess-match': fileURLToPath(new URL('../../packages/chess-match/src/index.ts', import.meta.url)),
      '@poker/sng': fileURLToPath(new URL('../../packages/sng/src/index.ts', import.meta.url)),
      '@poker/api-wallet': fileURLToPath(new URL('../../packages/api/src/wallet.ts', import.meta.url)),
      '@poker/api-wallet-worker': fileURLToPath(new URL('../../packages/api/src/wallet-worker.ts', import.meta.url)),
      'cosmjs-types': fileURLToPath(new URL('../../packages/chain/node_modules/cosmjs-types', import.meta.url)),
      'zod': fileURLToPath(new URL('../../packages/chain/node_modules/zod', import.meta.url)),
      'chess.js': fileURLToPath(new URL('../../packages/chess/node_modules/chess.js', import.meta.url)),
    },
  },
  test: {
    include: ['docs/qa/tests/escrow-regression.test.ts'],
    globalSetup: './docs/qa/tests/escrow-global-setup.ts',
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    fileParallelism: false,
  },
})
