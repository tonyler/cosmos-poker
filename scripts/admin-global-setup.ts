import pg from 'pg'
import type { GlobalSetupContext } from 'vitest/node'
import { startTestStack } from './test-stack.js'

declare module 'vitest' {
  interface ProvidedContext {
    adminDatabaseUrl: string
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  const stack = await startTestStack({ migrations: ['ledger', 'sng', 'chain', 'gateway'] })
  pg.types.setTypeParser(20, BigInt) // bigint columns as BigInt
  provide('adminDatabaseUrl', stack.databaseUrl)
  return stack.stop
}
