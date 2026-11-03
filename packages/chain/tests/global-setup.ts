import type { GlobalSetupContext } from 'vitest/node'
import { startTestStack } from '../../../scripts/test-stack.js'

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const stack = await startTestStack({ migrations: ['ledger', 'sng', 'chain'] })
  provide('databaseUrl', stack.databaseUrl)
  return stack.stop
}
