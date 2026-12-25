// PM2 process definitions for the poker platform.
// Start: pm2 start ecosystem.config.cjs
// Save:  pm2 save && pm2 startup

const ROOT = __dirname
const TSX = `${ROOT}/node_modules/.bin/tsx`
const fs = require('node:fs')
const { parseEnv } = require('node:util')

// Load the same file used for migrations.  This makes `pm2 restart` safe too:
// processes cannot silently keep an old DATABASE_URL after .env is changed.
// Parse into a local object so isolated worker secrets can never leak into
// process.env or into keyless processes (poker-api, poker-gateway).
const envFile = process.env.ENV_FILE || `${ROOT}/.env`
if (!fs.existsSync(envFile)) throw new Error(`Environment file not found: ${envFile}`)
const fileEnv = parseEnv(fs.readFileSync(envFile, 'utf8'))

const mergedEnv = {
  ...process.env,
  ...fileEnv,
}

// Defense-in-depth: never expose signing mnemonics to keyless API/gateway processes,
// even if present in the invoking shell or main .env file.
const SECRET_KEYS = ['WALLET_SIGNER_MNEMONIC', 'WALLET_SPONSOR_MNEMONIC', 'WITHDRAWAL_MNEMONIC']
function stripSecrets(source) {
  const clean = { ...source }
  for (const key of SECRET_KEYS) delete clean[key]
  return clean
}

const walletEscrowEnabled = mergedEnv.WALLET_ESCROW_ENABLED === 'true'

const env = {
  ...stripSecrets(mergedEnv),
  NODE_OPTIONS: '--import tsx/esm',
  NODE_ENV: mergedEnv.NODE_ENV ?? 'production',
  LOG_LEVEL: mergedEnv.LOG_LEVEL ?? 'info',
  // Legacy withdrawals are always disabled when wallet escrow is enabled.
  WITHDRAWALS_ENABLED: !walletEscrowEnabled && mergedEnv.WITHDRAWAL_MNEMONIC ? 'true' : 'false',
}

const apps = [
  {
    name: 'poker-gateway',
    script: TSX,
    args: 'src/server.ts',
    cwd: `${ROOT}/packages/gateway`, // resolve @poker/* from package's own node_modules
    interpreter: 'none',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 2000,
    env: {
      ...env,
      GATEWAY_WS_PORT: '4006',
      GATEWAY_MGMT_PORT: '4007',
    },
  },
  {
    name: 'poker-api',
    script: TSX,
    args: 'src/server.ts',
    cwd: `${ROOT}/packages/api`, // resolve @poker/* from package's own node_modules
    interpreter: 'none',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 2000,
    env: {
      ...env,
      PORT: '3006',
      HOST: '0.0.0.0',
      GATEWAY_MGMT_URL: 'http://127.0.0.1:4007',
      TURN_TIMEOUT_MS: '45000',
      SHOWDOWN_TRANSITION_MS: '2500',
    },
  },
]

if (walletEscrowEnabled) {
  // Isolated wallet & sponsor feegrant worker: loads .env.wallet-worker ONLY for itself.
  const workerEnvFile = process.env.WALLET_WORKER_ENV_FILE || `${ROOT}/.env.wallet-worker`
  if (!fs.existsSync(workerEnvFile)) {
    throw new Error(`Wallet worker environment file not found: ${workerEnvFile}`)
  }
  const workerSecrets = parseEnv(fs.readFileSync(workerEnvFile, 'utf8'))
  apps.push({
    name: 'poker-wallet-worker',
    script: TSX,
    args: 'src/wallet-worker-entry.ts',
    cwd: `${ROOT}/packages/api`,
    interpreter: 'none',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 5000,
    env: {
      ...env,
      ...workerSecrets,
      NODE_OPTIONS: '--import tsx/esm',
    },
  })
} else {
  apps.push({
    name: 'poker-watcher',
    script: TSX,
    args: 'src/watcher-entry.ts',
    cwd: `${ROOT}/packages/chain`,
    interpreter: 'none',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 5000,
    env: {
      ...env,
      NODE_OPTIONS: '--import tsx/esm',
    },
  })

  // Do not expose withdrawals until a signing key is explicitly configured. When
  // it is configured, keep the processor under PM2 so accepted requests cannot
  // remain permanently queued.
  if (mergedEnv.WITHDRAWAL_MNEMONIC) {
    apps.push({
      name: 'poker-withdrawal-worker',
      script: TSX,
      args: 'src/withdrawal-worker-entry.ts',
      cwd: `${ROOT}/packages/chain`,
      interpreter: 'none',
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      env: {
        ...env,
        WITHDRAWAL_MNEMONIC: mergedEnv.WITHDRAWAL_MNEMONIC,
        NODE_OPTIONS: '--import tsx/esm',
      },
    })
  }
}

if (mergedEnv.FREE_BOTS_ENABLED === 'true') {
  apps.push({
    name: 'poker-free-bots',
    script: TSX,
    args: 'scripts/free-bots.ts',
    cwd: ROOT,
    interpreter: 'none',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 5000,
    env: { ...env, NODE_OPTIONS: '--import tsx/esm' },
  })
}

module.exports = {
  apps,
}
