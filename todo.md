# To production, with on-chain deposits and withdrawals

## Legal (blocks launch)
- Real-money gambling licence for every market served, or a legal opinion that the format is allowed
- KYC/AML: identity checks, deposit/withdrawal monitoring, sanctions screening
- Geo-blocking for markets that aren't licensed
- Age verification (18+ or the local minimum)
- Terms of service, privacy policy, responsible-gambling page, complaints process
- Self-exclusion and deposit limits in the miniapp, not only in the bot

## Funds and wallets
- Separate the deposit address from the withdrawal hot wallet (today one key holds both)
- Keep most funds in cold storage or multisig; top up a small hot wallet automatically
- Move the hot-wallet mnemonic out of env vars into a secrets manager or KMS/HSM
- Mainnet config (`env.mainnet.example`): chain id, RPC endpoints with failover, denom, gas
- Daily withdrawal limit in the database (today a JSON file on disk, reset on every deploy)
- Withdrawal limits and review thresholds by amount (auto-pay small, hold large for review)
- Turn withdrawals on in production (`WITHDRAWALS_ENABLED`, off by default)
- Fee policy: decide who pays network fees, and show the cost before a withdrawal

## Chain services
- Run the deposit watcher and withdrawal worker as supervised services, with restart limits
- Alert when the watcher lags or stops polling (`/health` reports cursor, lag, last poll)
- Use more than one RPC provider; handle reorgs and pruned nodes
- Resolve unmatched deposits (wrong or missing memo) from an admin screen, not only the CLI
- Show deposit progress in the wallet (seen on chain → credited)
- Regular on-chain solvency checks against the ledger, with alerts (cron exists; needs an owner)

## Fairness (provable on chain)
- Verify-a-hand screen: show the seed commitment, the revealed seed and the reshuffle
- Publish each hand's seed commitment on chain (or a daily Merkle root) so it can't be changed later
- Downloadable hand histories

## Operations
- Admin dashboard: needs_review tables, withdrawals, unmatched deposits, user lookup, audit log
- Monitoring and alerts: errors, latency, gateway rooms, settlement failures, solvency drift
- Postgres backups with tested restores, point-in-time recovery, encryption at rest
- Runbooks: stuck table, failed withdrawal, chain halt, RPC outage, key compromise
- Staging environment on testnet that mirrors production

## Scale and reliability
- More than one gateway process (today all rooms live in one process's memory)
- Redis with persistence and failover (sessions, room snapshots, locks)
- Load test: many tables, reconnect storms, slow clients
- Zero-downtime deploys that don't drop live hands

## Security
- External security audit: ledger, withdrawal flow, auth, gateway protocol
- Rate limiting and message-size limits on the WebSocket gateway
- Content-Security-Policy; self-host fonts and avatars (no Google Fonts, no robohash)
- Collusion and bot detection (shared IPs, chip dumping, impossible timing)
- Dependency and secret scanning in CI

## Product
- Real lobby flow tested in the Telegram client on iOS and Android
- Haptics checked inside Telegram
- Tournament formats finalised (blind structures, payouts, late registration)
- Support channel inside the miniapp
