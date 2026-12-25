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
import pino from 'pino'

export { pollOnce } from './watcher.js'
export { getWatcherHealth } from './cursor.js'
export { resolveUnmatched, insertUnmatched } from './unmatched.js'
export { requestWithdrawal, transition, WithdrawalError } from './withdrawals.js'
export { reconcileSolvency } from './reconcile.js'
export { createRpcAdapter, checkTxByHash } from './rpc.js'
export { ATOM_DENOM, COSMOS_ADDRESS_PREFIX, COSMOS_HUB_CHAIN_ID } from './network.js'
export type { WatcherHealth } from './cursor.js'
export type { Deposit, TxData, WatcherConfig, WithdrawalRow, WithdrawalStatus, BalanceAdapter, Logger } from './types.js'
export type { SolvencyReport } from './reconcile.js'
export type { SigningAdapter, SignerData } from './signing.js'
export { BroadcastRejectedError, createCosmosSigningAdapter, txHashFromBytes } from './signing.js'
export { RedisLock } from './lock.js'

function makeSharedResources(config: ReturnType<typeof loadConfig>) {
  pg.types.setTypeParser(20, BigInt)
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL })
  ledger.init({ connectionString: config.DATABASE_URL })
  const redis = new Redis(config.REDIS_URL)
  const log = pino({ level: 'info' })

  process.on('SIGTERM', async () => {
    log.info({}, 'SIGTERM: shutting down')
    await pool.end()
    await ledger.close()
    redis.disconnect()
    process.exit(0)
  })

  return { pool, redis, log }
}

export async function startWatcher(): Promise<never> {
  if (process.env.WALLET_ESCROW_ENABLED === 'true') throw new Error('Use the dedicated wallet worker')
  const config = loadConfig()
  const rpc = await createRpcAdapter(config.RPC_URL, config.CHAIN_ID, config.DENOM)
  const { pool, redis, log } = makeSharedResources(config)
  const lock = new RedisLock(redis, `chain-watcher:${randomUUID()}`, 'chain:watcher:lock')

  log.info({ depositAddress: config.DEPOSIT_ADDRESS }, 'Chain watcher starting')

  return runWatcher({
    rpc,
    pool,
    lock,
    config: {
      depositAddress: config.DEPOSIT_ADDRESS,
      pollIntervalMs: config.POLL_INTERVAL_MS,
      denom: config.DENOM,
    },
    log,
  })
}

export async function startWithdrawalWorker(): Promise<void> {
  if (process.env.LEGACY_SETTLEMENT_ENABLED !== 'true' || process.env.WALLET_ESCROW_ENABLED === 'true') {
    throw new Error('Legacy withdrawals disabled')
  }
  const config = loadConfig()
  if (!config.WITHDRAWAL_MNEMONIC) {
    console.error('WITHDRAWAL_MNEMONIC is required to run the withdrawal worker')
    process.exit(1)
  }
  const signing = await createCosmosSigningAdapter(config.RPC_URL, config.WITHDRAWAL_MNEMONIC, {
    gasLimit: config.GAS_LIMIT,
    chainId: config.CHAIN_ID,
    bech32Prefix: config.BECH32_PREFIX,
    denom: config.DENOM,
  })
  if (signing.fromAddress !== config.DEPOSIT_ADDRESS) throw new Error('Wrong legacy withdrawal signer')
  const { pool, redis, log } = makeSharedResources(config)
  const lock = new RedisLock(redis, `chain-withdrawal-worker:${randomUUID()}`, 'chain:withdrawal-worker:lock')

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

export { validAccount, walletPolicy, inspectReceipt, receiptAction } from './wallet.js'
export type { WalletPolicy } from './wallet.js'
export { balanced, walletTotals, recoverPayment, sendNextPayment } from './wallet-payments.js'
export { allowanceLimit, coversSend, createWalletRpc, createWalletRpcFromClients } from './wallet-rpc.js'
export type { WalletRpcOptions, WalletRpcQueryClient, WalletRpcStatusClient } from './wallet-rpc.js'
export {
  MSG_SEND_TYPE_URL,
  MSG_GRANT_ALLOWANCE_TYPE_URL,
  MSG_REVOKE_ALLOWANCE_TYPE_URL,
  MAX_PLAYER_GRANT_TTL_SEC,
  validateGrantTarget,
  buildAllowedSendAllowance,
  buildFeegrantMessages,
  isStrictEscrowSendAllowance,
  isStrictPlayerSendAllowance,
  ensureEscrowGrant,
  queryFeegrantAllowance,
  createCosmosFeegrantAdapter,
} from './wallet-feegrant.js'
export type { FeegrantAdapter, FeegrantAllowance, GrantSendParams } from './wallet-feegrant.js'
