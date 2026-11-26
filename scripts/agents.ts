/**
 * scripts/agents.ts — beta-testing agents that play real games.
 *
 * Each agent has its own Cosmos wallet (derived from the app mnemonic,
 * indices 1-6). They sign in via the real Keplr auth flow, deposit ATOM,
 * register for tables, play poker, and withdraw winnings.
 *
 * Usage:
 *   pnpm agents                  # run all 6 agents in a loop
 *   pnpm agents --agent 2        # run only agent-2
 *   pnpm agents --once           # one full cycle then exit
 *   pnpm agents --list           # print addresses and balances then exit
 */

import { Secp256k1HdWallet, makeCosmoshubPath } from '@cosmjs/amino'
import { toBase64 } from '@cosmjs/encoding'
import { StargateClient, SigningStargateClient } from '@cosmjs/stargate'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import WebSocket from 'ws'

// ── Config ────────────────────────────────────────────────────────────────────

const env = parseEnv(readFileSync(new URL('../.env', import.meta.url).pathname, 'utf8'))
const MNEMONIC   = env.WITHDRAWAL_MNEMONIC!
const API_BASE   = `http://localhost:${env.PORT ?? 3006}`
const WS_URL     = `ws://localhost:${env.GATEWAY_WS_PORT ?? 4006}`
const RPC_URL    = env.RPC_URL ?? 'https://rpc.cosmos.directory/cosmoshub'
const DEPOSIT_ADDRESS = env.DEPOSIT_ADDRESS!
const DENOM      = env.DENOM ?? 'uatom'
const MIN_DEPOSIT = 1_100_000n  // 1.1 ATOM — covers 1 ATOM buy-in + fees

const AGENTS_FILE = new URL('../.agents.json', import.meta.url).pathname
const agents: { index: number; name: string; address: string; path: string }[] =
  JSON.parse(readFileSync(AGENTS_FILE, 'utf8'))

// CLI flags
const args = process.argv.slice(2)
const onlyAgent = args.includes('--agent') ? parseInt(args[args.indexOf('--agent') + 1]) : null
const onceMode  = args.includes('--once')
const listMode  = args.includes('--list')

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(name: string, msg: string) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [${name}] ${msg}`)
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)) }
function rand(min: number, max: number) { return Math.floor(Math.random() * (max - min + 1)) + min }

async function api(path: string, token?: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as { error?: string }
    throw new Error(`${path} → ${res.status} ${err.error ?? ''}`)
  }
  return res.json()
}

// ── Wallet auth (mirrors Keplr signArbitrary flow) ────────────────────────────

async function getWallet(index: number): Promise<Secp256k1HdWallet> {
  return Secp256k1HdWallet.fromMnemonic(MNEMONIC, {
    prefix: 'cosmos',
    hdPaths: [makeCosmoshubPath(index)],
  })
}

async function signIn(name: string, wallet: Secp256k1HdWallet): Promise<string> {
  const [acct] = await wallet.getAccounts()
  const address = acct.address

  // 1. get one-time challenge message (POST with address, returns { message })
  const { message } = await api('/api/session/wallet/challenge', undefined, { address }) as { message: string }

  // 2. sign it — ADR-036 arbitrary message, same as Keplr signArbitrary
  const signDoc = {
    chain_id: '',
    account_number: '0',
    sequence: '0',
    fee: { gas: '0', amount: [] as never[] },
    msgs: [{ type: 'sign/MsgSignData', value: { signer: address, data: toBase64(new TextEncoder().encode(message)) } }],
    memo: '',
  }
  const { signature } = await wallet.signAmino(address, signDoc)

  // 3. exchange for session token
  const { token } = await api('/api/session/wallet', undefined, {
    address,
    pubKey: signature.pub_key.value,
    signature: signature.signature,
  }) as { token: string }

  log(name, `signed in as ${address.slice(0, 14)}…`)
  return token
}

// ── On-chain deposit ──────────────────────────────────────────────────────────

async function getChainBalance(address: string): Promise<bigint> {
  const client = await StargateClient.connect(RPC_URL)
  const coin = await client.getBalance(address, DENOM)
  client.disconnect()
  return BigInt(coin.amount)
}

async function depositIfNeeded(
  name: string,
  wallet: Secp256k1HdWallet,
  token: string,
  amountUatom: bigint,
): Promise<boolean> {
  // Get the memo code for this user's deposit routing
  const me = await api('/api/me', token) as { memoCode?: string; availableBalanceUatom?: string }
  const inApp = BigInt(me.availableBalanceUatom ?? '0')
  if (inApp >= 1_000_000n) { log(name, `in-app balance ${inApp} uatom, skip deposit`); return false }

  const [acct] = await wallet.getAccounts()
  const onChain = await getChainBalance(acct.address)
  if (onChain < amountUatom + 10_000n) {
    log(name, `⚠ on-chain balance ${onChain} uatom too low to deposit — fund ${acct.address}`)
    return false
  }

  const signingClient = await SigningStargateClient.connectWithSigner(RPC_URL, wallet as any)
  log(name, `depositing ${amountUatom} uatom → memo: ${me.memoCode}`)
  await signingClient.sendTokens(
    acct.address,
    DEPOSIT_ADDRESS,
    [{ denom: DENOM, amount: String(amountUatom) }],
    { amount: [{ denom: DENOM, amount: '5000' }], gas: '200000' },
    me.memoCode ?? '',
  )
  signingClient.disconnect()
  log(name, 'deposit tx broadcast — waiting ~15s for watcher to credit…')
  await sleep(15_000)
  return true
}

// ── Play a table ──────────────────────────────────────────────────────────────

async function playTable(name: string, token: string, tableId: string): Promise<void> {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL)
    let done = false
    let lastActedSeq = -1
    const finish = () => { if (!done) { done = true; ws.close(); resolve() } }
    setTimeout(finish, 5 * 60 * 1000) // max 5min per table

    ws.on('open', () => {
      // Auth via message, not query string
      ws.send(JSON.stringify({ type: 'auth', token }))
    })

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'state') {
          if (msg.tableId && msg.tableId !== tableId) return
          const view = msg.view
          if (!view) return
          if (view.status === 'finished') { finish(); return }
          if (view.actingUserId !== view.myUserId || msg.seq === lastActedSeq) return
          if (!Array.isArray(view.legalActions) || view.legalActions.length === 0) return

          // Simple strategy: check if possible, else call, else fold
          const actions: string[] = view.legalActions.map((a: { action: string }) => a.action)
          let pick = view.legalActions[0]
          if (actions.includes('check')) pick = view.legalActions.find((a: any) => a.action === 'check')
          else if (actions.includes('call')) pick = view.legalActions.find((a: any) => a.action === 'call')
          else if (actions.includes('fold')) pick = view.legalActions.find((a: any) => a.action === 'fold')

          lastActedSeq = msg.seq
          const needsAmount = (pick.action === 'bet' || pick.action === 'raise') && pick.minAmount != null
          log(name, `table ${(msg.tableId as string).slice(0, 8)} → ${pick.action}${needsAmount ? ` ${pick.minAmount}` : ''}`)
          // tableId and seq are required by the gateway's ActionMsg schema
          ws.send(JSON.stringify({
            type: 'action',
            tableId: msg.tableId,
            seq: msg.seq,
            action: pick.action,
            ...(needsAmount ? { amount: pick.minAmount } : {}),
          }))
        }
        if ((msg.type === 'finished' || msg.type === 'cancelled') && (!msg.tableId || msg.tableId === tableId)) finish()
      } catch {}
    })

    ws.on('error', (e) => { log(name, `ws error: ${e.message}`); finish() })
    ws.on('close', finish)
  })
}

// ── Main agent loop ───────────────────────────────────────────────────────────

async function runAgent(agent: typeof agents[0]): Promise<void> {
  const { name, index } = agent
  const wallet = await getWallet(index)

  while (true) {
    try {
      const token = await signIn(name, wallet)

      // Deposit if balance is low
      await depositIfNeeded(name, wallet, token, MIN_DEPOSIT)

      // Find an open table to join
      const sngs = await api('/api/sngs', token) as Array<{ id: string; status: string; registeredCount: number; maxPlayers: number; startsAt: string | null }>
      const tables = sngs.filter(s => !s.startsAt && s.status === 'open' && s.registeredCount < s.maxPlayers)

      if (tables.length === 0) {
        log(name, 'no open tables, waiting 30s…')
        await sleep(30_000)
        continue
      }

      // Pick a random table
      const table = tables[rand(0, tables.length - 1)]
      log(name, `registering for table ${table.id.slice(0, 8)}…`)
      await api(`/api/sngs/${table.id}/register`, token, {})
      await playTable(name, token, table.id)

      // Maybe withdraw after playing
      const me = await api('/api/me', token) as { availableBalanceUatom?: string }
      const bal = BigInt(me.availableBalanceUatom ?? '0')
      if (bal >= BigInt(env.MIN_WITHDRAWAL_UATOM ?? '200000')) {
        const [acct] = await wallet.getAccounts()
        log(name, `withdrawing ${bal} uatom → ${acct.address}`)
        await api('/api/withdrawals', token, {
          amountUatom: String(bal),
          toAddress: acct.address,
          idempotencyKey: randomUUID(),
        }).catch(e => log(name, `withdraw failed: ${e.message}`))
      }

      if (onceMode) return
      await sleep(rand(5_000, 15_000)) // small pause between games
    } catch (e: any) {
      log(name, `error: ${e.message}`)
      await sleep(30_000)
    }
  }
}

// ── Entry point ───────────────────────────────────────────────────────────────

async function main() {
  if (listMode) {
    const rpc = await StargateClient.connect(RPC_URL)
    for (const a of agents) {
      const coin = await rpc.getBalance(a.address, DENOM)
      console.log(`${a.name}  ${a.address}  ${coin.amount} uatom`)
    }
    rpc.disconnect()
    return
  }

  const pool = onlyAgent ? agents.filter(a => a.index === onlyAgent) : agents
  if (!pool.length) { console.error('no agents matched'); process.exit(1) }

  log('agents', `starting ${pool.length} agent(s)…`)
  await Promise.all(pool.map(runAgent))
}

main().catch(e => { console.error(e); process.exit(1) })
