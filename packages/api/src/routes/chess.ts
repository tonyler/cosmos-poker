import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { randomBytes, createHash } from 'node:crypto'
import { authenticate, optionalAuthenticate, authedRateLimitKey } from '../plugins/auth.js'
import * as chessMatch from '@poker/chess-match'
import { ChessMatchError } from '@poker/chess-match'
import type { EscrowClient } from '@poker/chain'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function atomToUatom(value: unknown): bigint | null {
  if (typeof value !== 'string' || value.length > 24 || !/^\d+(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const uatom = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  return uatom
}

function toMatchInfo(m: chessMatch.ChessMatchRow) {
  return {
    id:              m.id,
    status:          m.status,
    creatorId:       m.creator_id,
    joinerId:        m.joiner_id,
    botMatch:        m.bot_match,
    whiteUserId:     m.white_user_id,
    blackUserId:     m.black_user_id,
    buyInUatom:      String(m.buyin_uatom),
    feeUatom:        String(m.fee_uatom),
    prizePoolUatom:  String(m.prize_pool_uatom),
    timeControl:     m.time_control,
    result:          m.result,
    winnerId:        m.winner_id,
    resultReason:    m.result_reason,
    createdAt:       m.created_at,
    startedAt:       m.started_at,
    finishedAt:      m.finished_at,
    escrowContract:  m.escrow_contract,
    contractSettled: m.contract_settled,
  }
}

async function getPlayerNames(pool: Pool, match: chessMatch.ChessMatchRow) {
  const ids = [match.white_user_id, match.black_user_id].filter(Boolean)
  if (!ids.length) return {}
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT id, COALESCE(display_name, first_name, username, 'Player') AS name FROM users WHERE id = ANY($1)`,
    [ids],
  )
  return Object.fromEntries(rows.map(({ id, name }) => [id, name]))
}

function sendMatchError(reply: FastifyReply, err: ChessMatchError) {
  const statuses: Record<string, number> = {
    INVALID_BUYIN: 400, BOT_MATCH_MUST_BE_FREE: 400, INVALID_TIME_CONTROL: 400, INSUFFICIENT_BALANCE: 402,
    FORBIDDEN: 403, NOT_FOUND: 404,
  }
  return reply.status(statuses[err.code] ?? 409).send({ error: err.message, code: err.code })
}

export const chessRoutes: FastifyPluginAsync<{ pool: Pool; escrow?: EscrowClient }> = async (fastify, { pool, escrow }) => {
  // POST /api/chess — create a match and auto-register the creator as the first player.
  fastify.post(
    '/api/chess',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const userId = request.user!.id

      const body = (request.body ?? {}) as {
        addBot?: unknown
        buyInAtom?: unknown
        timeControl?: unknown
      }

      if (body.addBot !== undefined && typeof body.addBot !== 'boolean') {
        return reply.status(400).send({ error: 'addBot must be a boolean' })
      }

      const buyInUatom = atomToUatom(body.buyInAtom ?? '0')
      if (buyInUatom === null) {
        return reply.status(400).send({ error: 'buyInAtom must be a non-negative ATOM amount with up to 6 decimals' })
      }

      const tc = body.timeControl as Record<string, unknown> | undefined
      if (!tc || typeof tc.initialTimeMs !== 'number' || typeof tc.incrementMs !== 'number') {
        return reply.status(400).send({ error: 'timeControl must be { initialTimeMs: number, incrementMs: number }' })
      }
      try {
        // ponytail: escrow for paid chess games, same pattern as poker SNGs
        const useEscrow = escrow && buyInUatom > 0n && body.addBot !== true
        let escrowSeed: string | undefined
        let escrowContract: string | undefined

        const { id } = await chessMatch.createMatch(pool, userId, buyInUatom, {
          initialTimeMs: tc.initialTimeMs,
          incrementMs: tc.incrementMs,
        }, body.addBot === true)

        if (useEscrow) {
          try {
            escrowSeed = randomBytes(32).toString('hex')
            const escrowSeedHash = createHash('sha256').update(escrowSeed).digest('hex')
            await escrow.createGame(id, buyInUatom, 2, escrowSeedHash)
            escrowContract = escrow.operatorAddress ?? undefined
            await pool.query(
              `UPDATE chess_matches SET escrow_contract = $2, escrow_seed = $3 WHERE id = $1`,
              [id, escrowContract, escrowSeed],
            )
          } catch (e) {
            await chessMatch.cancelMatch(pool, id, userId).catch(() => {})
            throw e
          }
        }

        const match = await chessMatch.getMatch(pool, id)
        const info = toMatchInfo(match!)
        if (useEscrow) {
          return reply.status(201).send({ ...info, escrow: escrow.buildJoinParams(id, buyInUatom) })
        }
        return reply.status(201).send(info)
      } catch (e) {
        if (e instanceof ChessMatchError) return sendMatchError(reply, e)
        throw e
      }
    },
  )

  // GET /api/chess — list open matches (auth optional: unauthenticated gets public data)
  fastify.get(
    '/api/chess',
    {
      preHandler: [optionalAuthenticate],
      config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async () => {
      const open = await chessMatch.listOpenMatches(pool)
      return open.map(toMatchInfo)
    },
  )

  fastify.get(
    '/api/chess/results',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async request => (await chessMatch.listRecentResults(pool, request.user!.id)).map(toMatchInfo),
  )

  // GET /api/chess/:id — match detail
  fastify.get(
    '/api/chess/:id',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const match = await chessMatch.getMatch(pool, id)
      if (!match) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id
      if (match.status !== 'open' && userId !== match.creator_id && userId !== match.joiner_id) {
        return reply.status(404).send({ error: 'Not found' })
      }
      const { rows: [room] } = await pool.query<{ status: string }>(
        `SELECT status FROM room_registry WHERE table_id = $1 AND game_type = 'chess'`, [id],
      )
      return { ...toMatchInfo(match), roomStatus: room?.status, playerNames: await getPlayerNames(pool, match) }
    },
  )

  // POST /api/chess/:id/join — join a match; triggers game start when 2nd player joins
  fastify.post(
    '/api/chess/:id/join',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id

      // ponytail: escrow games — return contract join params instead of custodial join
      const match = await chessMatch.getMatch(pool, id)
      if (!match) return reply.status(404).send({ error: 'Not found' })
      if (match.escrow_contract && escrow && match.buyin_uatom > 0n) {
        return reply.status(202).send({
          pending: true,
          escrow: escrow.buildJoinParams(id, match.buyin_uatom),
        })
      }

      try {
        await chessMatch.joinMatch(pool, id, userId)
      } catch (e) {
        if (e instanceof ChessMatchError) return sendMatchError(reply, e)
        throw e
      }

      const updated = await chessMatch.getMatch(pool, id)
      return toMatchInfo(updated!)
    },
  )

  // DELETE /api/chess/:id/join — leave before the game starts
  fastify.delete(
    '/api/chess/:id/join',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id
      try {
        await chessMatch.leaveMatch(pool, id, userId)
        return { ok: true }
      } catch (e) {
        if (e instanceof ChessMatchError) return sendMatchError(reply, e)
        throw e
      }
    },
  )

  // DELETE /api/chess/:id — cancel an open match (creator only)
  fastify.delete(
    '/api/chess/:id',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id
      try {
        await chessMatch.cancelMatch(pool, id, userId)
        return { ok: true }
      } catch (e) {
        if (e instanceof ChessMatchError) return sendMatchError(reply, e)
        throw e
      }
    },
  )

  // GET /api/chess/:id/escrow-status — poll contract to check if player joined on-chain.
  fastify.get(
    '/api/chess/:id/escrow-status',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id

      const match = await chessMatch.getMatch(pool, id)
      if (!match?.escrow_contract || !escrow) {
        return reply.status(404).send({ error: 'Not an escrow game' })
      }

      const { rows: [user] } = await pool.query<{ cosmos_address: string | null }>(
        `SELECT cosmos_address FROM users WHERE id = $1`, [userId],
      )
      if (!user?.cosmos_address) {
        return reply.status(400).send({ error: 'No cosmos address linked to your account' })
      }

      const joined = await escrow.isJoined(id, user.cosmos_address)
      if (!joined) return { status: 'pending', joined: false }

      // Both players joined on-chain? Start the match (idempotent)
      let started = false
      if (match.status === 'open') {
        try {
          // Check if both players are on-chain
          const game = await escrow.queryGame(id)
          if (game.player_count >= 2) {
            const result = await chessMatch.joinMatch(pool, id, userId, { skipBalanceCheck: true })
            started = result.started
          }
        } catch (e) {
          if (e instanceof ChessMatchError && e.code !== 'ALREADY_JOINED') {
            return reply.status(409).send({ error: e.message, code: e.code })
          }
        }
      }

      return { status: 'confirmed', joined: true, registered: true, started }
    },
  )

  // GET /api/chess/:id/claim — return contract exec params for a winner to claim their payout.
  fastify.get(
    '/api/chess/:id/claim',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })

      const match = await chessMatch.getMatch(pool, id)
      if (!match?.escrow_contract || !escrow) {
        return reply.status(404).send({ error: 'Not an escrow game' })
      }
      if (!match.contract_settled) {
        return reply.status(409).send({ error: 'Game not yet settled on contract' })
      }

      const userId = request.user!.id
      const participated = await chessMatch.isParticipant(pool, id, userId)
      if (!participated) {
        return reply.status(403).send({ error: 'Only participants can claim' })
      }

      return { claim: escrow.buildClaimParams(id) }
    },
  )

  // GET /api/chess/:id/moves — PGN history (auth-gated, participants only, post-game)
  fastify.get(
    '/api/chess/:id/moves',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: authedRateLimitKey } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!UUID.test(id)) return reply.status(404).send({ error: 'Not found' })
      const userId = request.user!.id

      const match = await chessMatch.getMatch(pool, id)
      if (!match) return reply.status(404).send({ error: 'Not found' })
      if (match.status !== 'finished') {
        return reply.status(409).send({ error: 'Move history is only available after the match finishes' })
      }
      const participated = await chessMatch.isParticipant(pool, id, userId)
      if (!participated) {
        return reply.status(403).send({ error: 'Only participants may access move history' })
      }
      const history = await chessMatch.getMoveHistory(pool, id)
      if (!history) return reply.status(404).send({ error: 'Move history not found' })
      return { matchId: id, pgn: history.pgn, result: history.result }
    },
  )
}
