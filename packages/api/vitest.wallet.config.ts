import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import base from './vitest.config.js'

// No global setup: the application test harness would start external containers.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: base.resolve,
  envDir: false,
  test: {
    include: ['wallet-tests/*.mock.ts', '../chain/tests/decoder.test.ts', '../chain/tests/config.test.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
})
