import type { GlobalSetupContext } from 'vitest/node'
import { startTestStack } from '../../../scripts/test-stack.js'

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string
    redisUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const stack = await startTestStack({ migrations: ['ledger', 'sng', 'chain', 'gateway'], redis: true })
  provide('databaseUrl', stack.databaseUrl)
  provide('redisUrl', stack.redisUrl!)
  return stack.stop
}
