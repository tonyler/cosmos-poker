// PM2 process definitions for the poker platform.
// Start: pm2 start ecosystem.config.cjs
// Save:  pm2 save && pm2 startup

const ROOT = __dirname
const TSX = `${ROOT}/node_modules/.bin/tsx`
const fs = require('node:fs')
const { parseEnv } = require('node:util')

// Load the same file used for migrations.  This makes `pm2 restart` safe too:
// processes cannot silently keep an old DATABASE_URL after .env is changed.
// Parse and assign explicitly because process.loadEnvFile intentionally lets a
// pre-existing PM2 environment win, which is the stale-config failure mode.
const envFile = process.env.ENV_FILE || `${ROOT}/.env`
if (!fs.existsSync(envFile)) throw new Error(`Environment file not found: ${envFile}`)
Object.assign(process.env, parseEnv(fs.readFileSync(envFile, 'utf8')))

// Production values now always originate in ENV_FILE (normally .env), rather
// than relying on whichever shell happened to start PM2.
const env = {
  ...process.env,
  NODE_OPTIONS: '--import tsx/esm',
  NODE_ENV: process.env.NODE_ENV ?? 'production',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  // The API only accepts withdrawals when a signing key starts the worker below.
  WITHDRAWALS_ENABLED: process.env.WITHDRAWAL_MNEMONIC ? 'true' : 'false',
}

const apps = [
    {
      name: 'poker-gateway',
      script: TSX,
      args: 'src/server.ts',
      cwd: `${ROOT}/packages/gateway`,  // resolve @poker/* from package's own node_modules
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
    },
    {
      name: 'poker-api',
      script: TSX,
      args: 'src/server.ts',
      cwd: `${ROOT}/packages/api`,  // resolve @poker/* from package's own node_modules
      interpreter: 'none',
      autorestart: true,
      max_restarts: 10,
      restart_delay: 2000,
      env: {
        ...env,
        PORT: '3006',
        HOST: '0.0.0.0',
        GATEWAY_MGMT_URL: 'http://127.0.0.1:4007',
        TURN_TIMEOUT_MS: '10000',
        SHOWDOWN_TRANSITION_MS: '2500',
      },
    },
]

if (process.env.FREE_BOTS_ENABLED === 'true') {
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

// The Telegram bot: lobby posts in the group, "your table is ready" messages
// and admin commands. It shares the miniapp's bot token unless BOT_TOKEN is set.
if (process.env.BOT_USERNAME) {
  apps.push({
    name: 'poker-bot',
    script: TSX,
    args: 'src/index.ts',
    cwd: `${ROOT}/apps/bot`,
    interpreter: 'none',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 5000,
    env: { ...env, BOT_TOKEN: process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN },
  })
}

// Do not expose withdrawals until a signing key is explicitly configured. When
// it is configured, keep the processor under PM2 so accepted requests cannot
// remain permanently queued.
if (process.env.WITHDRAWAL_MNEMONIC) {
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
      WITHDRAWAL_MNEMONIC: process.env.WITHDRAWAL_MNEMONIC,
      NODE_OPTIONS: '--import tsx/esm',
    },
  })
}

module.exports = {
  apps,
}
