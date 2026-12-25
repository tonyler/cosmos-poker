import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { defineConfig } from 'vitest/config'

const miniappDir = fileURLToPath(new URL('../../apps/miniapp', import.meta.url))
const miniappRequire = createRequire(new URL('../../apps/miniapp/package.json', import.meta.url))
const react = miniappRequire('@vitejs/plugin-react')
const nm = (pkg: string) => fileURLToPath(new URL(`../../apps/miniapp/node_modules/${pkg}`, import.meta.url))

export default defineConfig({
  root: miniappDir,
  plugins: [typeof react === 'function' ? react() : react.default()],
  resolve: {
    alias: {
      '@testing-library/react': nm('@testing-library/react'),
      '@testing-library/jest-dom': nm('@testing-library/jest-dom'),
      '@cosmjs/stargate': nm('@cosmjs/stargate'),
      'react/jsx-dev-runtime': nm('react/jsx-dev-runtime'),
      'react/jsx-runtime': nm('react/jsx-runtime'),
      'react-dom': nm('react-dom'),
      'react': nm('react'),
    },
    dedupe: ['react', 'react-dom'],
  },
  test: {
    include: [fileURLToPath(new URL('./tests/ui-lounge-regression.test.tsx', import.meta.url))],
    environment: 'jsdom',
    setupFiles: [fileURLToPath(new URL('../../apps/miniapp/tests/setup.ts', import.meta.url))],
    globals: true,
    testTimeout: 15_000,
  },
})
