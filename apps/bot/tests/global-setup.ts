import type { GlobalSetupContext } from 'vitest/node'
import { startTestStack } from '../../../scripts/test-stack.js'

declare module 'vitest' {
  interface ProvidedContext {
    botDbUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const stack = await startTestStack({ migrations: ['ledger', 'sng', 'chain', 'gateway', 'bot'] })
  provide('botDbUrl', stack.databaseUrl)
  return stack.stop
}
