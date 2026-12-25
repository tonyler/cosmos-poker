/**
 * TypeScript client for the poker-escrow CosmWasm contract.
 *
 * Server-side: operator signs CreateGame / SettleGame / CancelGame.
 * Client-side: the API returns execute params for the frontend to sign
 *              JoinGame and Claim via Keplr / Leap / etc.
 */

import { SigningCosmWasmClient, CosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'
import { SignDoc } from 'cosmjs-types/cosmos/tx/v1beta1/tx.js'

// ── Types mirroring the contract's msg.rs ────────────────────────────────────

export interface PayoutEntry { address: string; amount: string }

export interface GameResponse {
  buy_in: string
  max_players: number
  player_count: number
  players: string[]
  status: 'open' | 'settled' | 'cancelled'
  payouts: PayoutEntry[]
}

export interface ClaimableResponse {
  amount: string
  claimed: boolean
}

/** Parameters the frontend needs to build an Execute tx in its wallet. */
export interface ExecParams {
  contractAddress: string
  msg: Record<string, unknown>
  funds: { denom: string; amount: string }[]
}

// ── Client ───────────────────────────────────────────────────────────────────

export interface EscrowClientOpts {
  rpcUrl: string
  contractAddress: string
  denom: string
  /** Operator mnemonic for server-side signing (createGame, settleGame, cancelGame). */
  mnemonic?: string
  bech32Prefix?: string
  gasPrice?: string
}

export interface EscrowClient {
  /** The operator wallet address (server's hot wallet). */
  readonly operatorAddress: string | null

  // ── Operator executes (server signs) ────────────────────────────────────
  createGame(gameId: string, buyIn: bigint, maxPlayers: number, seedHash: string): Promise<string>
  settleGame(gameId: string, payouts: PayoutEntry[], seedReveal: string): Promise<string>
  cancelGame(gameId: string): Promise<string>

  // ── Queries ─────────────────────────────────────────────────────────────
  queryGame(gameId: string): Promise<GameResponse>
  queryClaimable(gameId: string, player: string): Promise<ClaimableResponse>
  isJoined(gameId: string, player: string): Promise<boolean>

  // ── Frontend message builders (user signs) ──────────────────────────────
  buildJoinParams(gameId: string, buyIn: bigint): ExecParams
  buildClaimParams(gameId: string): ExecParams
}

export async function createEscrowClient(opts: EscrowClientOpts): Promise<EscrowClient> {
  const { rpcUrl, contractAddress, denom, bech32Prefix = 'cosmos' } = opts
  const gasPrice = GasPrice.fromString(opts.gasPrice ?? `0.025${denom}`)

  // Read-only client for queries
  const queryClient = await CosmWasmClient.connect(rpcUrl)

  // Signing client for operator actions (optional — not needed if only querying)
  let signingClient: SigningCosmWasmClient | null = null
  let operatorAddress: string | null = null

  if (opts.mnemonic) {
    const wallet = await DirectSecp256k1HdWallet.fromMnemonic(opts.mnemonic, { prefix: bech32Prefix })
    const [account] = await wallet.getAccounts()
    operatorAddress = account.address
    signingClient = await SigningCosmWasmClient.connectWithSigner(rpcUrl, wallet, { gasPrice })

    // ponytail: cosmjs overflows on account numbers > 2^53 (Chihuahua testnet).
    // Monkey-patch sign() to fetch account info via REST and inject Long-encoded
    // accountNumber through SignDoc.fromPartial. Upgrade path: cosmjs v1 fixes this.
    const restUrl = rpcUrl.replace('-rpc.', '-api.')
    const origSign = (signingClient as any).sign.bind(signingClient)
    ;(signingClient as any).sign = async function(
      signerAddress: string, messages: any[], fee: any, memo: string, explicitSignerData?: any,
    ) {
      if (!explicitSignerData) {
        const res = await fetch(`${restUrl}/cosmos/auth/v1beta1/accounts/${operatorAddress}`)
        const data = await res.json() as { account: { account_number: string; sequence: string } }
        const chainId = await signingClient!.getChainId()
        explicitSignerData = {
          accountNumber: parseInt(data.account.account_number),
          sequence: parseInt(data.account.sequence),
          chainId,
        }
      }
      const realAccountNumber = await (async () => {
        const res = await fetch(`${restUrl}/cosmos/auth/v1beta1/accounts/${operatorAddress}`)
        const data = await res.json() as { account: { account_number: string; sequence: string } }
        return data.account.account_number
      })()
      const origSignDirect = wallet.signDirect.bind(wallet)
      wallet.signDirect = async (address: string, signDoc: any) => {
        const fixed = SignDoc.fromPartial({
          bodyBytes: signDoc.bodyBytes,
          authInfoBytes: signDoc.authInfoBytes,
          chainId: signDoc.chainId,
          accountNumber: realAccountNumber as any, // ponytail: fromPartial handles string → Long
        })
        return origSignDirect(address, {
          bodyBytes: fixed.bodyBytes,
          authInfoBytes: fixed.authInfoBytes,
          chainId: fixed.chainId,
          accountNumber: fixed.accountNumber,
        })
      }
      try {
        return await origSign(signerAddress, messages, fee, memo, explicitSignerData)
      } finally {
        wallet.signDirect = origSignDirect
      }
    }
  }

  function requireSigning(): SigningCosmWasmClient {
    if (!signingClient) throw new Error('Escrow client has no signing wallet configured')
    return signingClient
  }

  return {
    operatorAddress,

    // ── Operator executes ───────────────────────────────────────────────

    async createGame(gameId, buyIn, maxPlayers, seedHash) {
      const client = requireSigning()
      const result = await client.execute(
        operatorAddress!,
        contractAddress,
        { create_game: { game_id: gameId, buy_in: String(buyIn), max_players: maxPlayers, seed_hash: seedHash } },
        'auto',
      )
      return result.transactionHash
    },

    async settleGame(gameId, payouts, seedReveal) {
      const client = requireSigning()
      const result = await client.execute(
        operatorAddress!,
        contractAddress,
        { settle_game: { game_id: gameId, payouts, seed_reveal: seedReveal } },
        'auto',
      )
      return result.transactionHash
    },

    async cancelGame(gameId) {
      const client = requireSigning()
      const result = await client.execute(
        operatorAddress!,
        contractAddress,
        { cancel_game: { game_id: gameId } },
        'auto',
      )
      return result.transactionHash
    },

    // ── Queries ─────────────────────────────────────────────────────────

    async queryGame(gameId) {
      return queryClient.queryContractSmart(contractAddress, { game: { game_id: gameId } })
    },

    async queryClaimable(gameId, player) {
      return queryClient.queryContractSmart(contractAddress, { claimable: { game_id: gameId, player } })
    },

    async isJoined(gameId, player) {
      const game: GameResponse = await queryClient.queryContractSmart(contractAddress, { game: { game_id: gameId } })
      return game.players.includes(player)
    },

    // ── Frontend message builders ───────────────────────────────────────

    buildJoinParams(gameId, buyIn) {
      return {
        contractAddress,
        msg: { join_game: { game_id: gameId } },
        funds: [{ denom, amount: String(buyIn) }],
      }
    },

    buildClaimParams(gameId) {
      return {
        contractAddress,
        msg: { claim: { game_id: gameId } },
        funds: [],
      }
    },
  }
}
