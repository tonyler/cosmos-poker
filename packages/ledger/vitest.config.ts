import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: './tests/global-setup.ts',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // forks mode keeps the globalSetup container alive across test files
    pool: 'forks',
  },
})
