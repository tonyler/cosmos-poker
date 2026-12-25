import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { hasPendingTicket, issueTicket, walletReady } from '../wallet.js'
import type { WalletPolicy } from '@poker/chain'
import { authenticate, optionalAuthenticate, authedRateLimitKey } from '../plugins/auth.js'
import * as chessMatch from '@poker/chess-match'
import { ChessMatchError } from '@poker/chess-match'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function atomToUatom(value: unknown): bigint | null {
  if (typeof value !== 'string' || value.length > 24 || !/^\d+(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const uatom = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  return uatom <= 9_000_000_000_000_000_000n ? uatom : null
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

export const chessRoutes: FastifyPluginAsync<{ pool: Pool; wallet?: WalletPolicy }> = async (fastify, { pool, wallet }) => {
  // POST /api/chess: create a match and auto-register the creator as the first player.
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
        if (body.addBot === true && buyInUatom > 0n) {
          return reply.status(400).send({ error: 'Bot matches must be free', code: 'BOT_MATCH_MUST_BE_FREE' })
        }
        if (buyInUatom > 0n && !await walletReady(pool,wallet)) {
          return reply.status(503).send({ error: 'Paid games unavailable', code: 'WALLET_CLOSED' })
        }
        if (buyInUatom > 0n && await hasPendingTicket(pool, userId)) {
          return reply.status(409).send({
            error: 'Another paid entry is awaiting confirmation. Do not send twice.',
            code: 'PENDING_WALLET_TICKET',
          })
        }
        const { id } = await chessMatch.createMatch(pool, userId, buyInUatom, {
          initialTimeMs: tc.initialTimeMs,
          incrementMs: tc.incrementMs,
        }, body.addBot === true, { walletEscrow: buyInUatom > 0n })

        const info = toMatchInfo((await chessMatch.getMatch(pool, id))!)
        if (buyInUatom === 0n) return reply.status(201).send(info)
        try {
          const ticket = await issueTicket(pool,wallet,'chess',id,userId)
          return reply.status(201).send({ ...info, ticket })
        } catch (e) {
          await chessMatch.cancelMatch(pool,id,userId).catch(() => {})
          throw e
        }
      } catch (e) {
        if (e instanceof ChessMatchError) return sendMatchError(reply, e)
        throw e
      }
    },
  )

  // GET /api/chess: list open matches (auth optional: unauthenticated gets public data)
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

  // GET /api/chess/:id; match detail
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

  // POST /api/chess/:id/join; join a match; triggers game start when 2nd player joins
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

      const match = await chessMatch.getMatch(pool, id)
      if (!match) return reply.status(404).send({ error: 'Not found' })
      if (match.escrow_contract || match.fee_uatom !== 0n) return reply.status(409).send({ error: 'Legacy contract under review' })
      if (match.buyin_uatom > 0n) {
        const ticket = await issueTicket(pool,wallet,'chess',id,userId)
        return reply.status(202).send({ ...toMatchInfo(match), ticket })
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

  // DELETE /api/chess/:id/join; leave before the game starts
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

  // DELETE /api/chess/:id; cancel an open match (creator only)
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

  // GET /api/chess/:id/moves; PGN history (auth-gated, participants only, post-game)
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
