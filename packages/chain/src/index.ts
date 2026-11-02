import pg from 'pg'
import { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'
import * as ledger from '@poker/ledger'
import { loadConfig } from './config.js'
import { createRpcAdapter } from './rpc.js'
import { RedisLock } from './lock.js'
import { runWatcher } from './watcher.js'
import { runWithdrawalWorker } from './withdrawal-worker.js'
import { createCosmosSigningAdapter } from './signing.js'
import { getWatcherStatus } from './status.js'
import pino from 'pino'

export { pollOnce } from './watcher.js'
export { getWatcherStatus } from './status.js'
export { resolveUnmatched, insertUnmatched } from './unmatched.js'
export { requestWithdrawal, transition, WithdrawalError } from './withdrawals.js'
export { reconcileSolvency } from './reconcile.js'
export { createRpcAdapter, checkTxByHash } from './rpc.js'
export type { WatcherStatus } from './status.js'
export type { Deposit, TxData, WatcherConfig, WithdrawalRow, WithdrawalStatus, BalanceAdapter, Logger } from './types.js'
export type { SolvencyReport } from './reconcile.js'
export type { SigningAdapter, SignerData } from './signing.js'

function makeSharedResources(config: ReturnType<typeof loadConfig>) {
  pg.types.setTypeParser(20, BigInt)
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL })
  ledger.init({ connectionString: config.DATABASE_URL })
  const redis = new Redis(config.REDIS_URL)
  const log = pino({ level: 'info' })

  process.on('SIGTERM', async () => {
    log.info({}, 'SIGTERM — shutting down')
    await pool.end()
    await ledger.close()
    redis.disconnect()
    process.exit(0)
  })

  return { pool, redis, log }
}

export async function startWatcher(): Promise<never> {
  const config = loadConfig()
  const { pool, redis, log } = makeSharedResources(config)
  const lock = new RedisLock(redis, `chain-watcher:${randomUUID()}`, 'chain:watcher:lock')
  const rpc = await createRpcAdapter(config.RPC_URL, { denom: config.DENOM })

  log.info({ depositAddress: config.DEPOSIT_ADDRESS }, 'Chain watcher starting')

  return runWatcher({
    rpc,
    pool,
    lock,
    config: {
      depositAddress: config.DEPOSIT_ADDRESS,
      pollIntervalMs: config.POLL_INTERVAL_MS,
      batchSize: config.BATCH_SIZE,
      batchDelayMs: config.BATCH_DELAY_MS,
      denom: config.DENOM,
    },
    log,
  })
}

export async function startWithdrawalWorker(): Promise<void> {
  const config = loadConfig()
  if (!config.WITHDRAWAL_MNEMONIC) {
    console.error('WITHDRAWAL_MNEMONIC is required to run the withdrawal worker')
    process.exit(1)
  }
  const { pool, redis, log } = makeSharedResources(config)
  const lock = new RedisLock(redis, `chain-withdrawal-worker:${randomUUID()}`, 'chain:withdrawal-worker:lock')
  const signing = await createCosmosSigningAdapter(config.RPC_URL, config.WITHDRAWAL_MNEMONIC, {
    prefix: config.BECH32_PREFIX,
    denom: config.DENOM,
    gasLimit: config.GAS_LIMIT,
  })

  log.info({ fromAddress: signing.fromAddress }, 'Withdrawal worker starting')

  return runWithdrawalWorker({
    signing,
    pool,
    lock,
    config: {
      pollIntervalMs: config.WITHDRAWAL_POLL_MS,
      pollTries: config.WITHDRAWAL_POLL_TRIES,
    },
    log,
  })
}
