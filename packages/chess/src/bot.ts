import { Chess } from 'chess.js'

const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 }

/** A lightweight practice opponent that looks for tactics one reply ahead. */
export function chooseBotMove(fen: string, random = Math.random): string | null {
  const board = new Chess(fen)
  const moves = board.moves({ verbose: true })
  let bestMove: string | null = null
  let bestScore = -Infinity
  for (const move of moves) {
    if (move.san.endsWith('#')) return move.lan

    board.move(move.lan)
    const replies = board.moves({ verbose: true })
    let worstReply = 0
    for (const reply of replies) {
      const replyScore = reply.san.endsWith('#') ? 100_000
        : (reply.captured ? VALUE[reply.captured] : 0) + (reply.promotion ? VALUE[reply.promotion] - VALUE.p : 0)
      worstReply = Math.max(worstReply, replyScore)
    }
    board.undo()

    const capture = move.captured ? VALUE[move.captured] : 0
    const promotion = move.promotion ? VALUE[move.promotion] - VALUE.p : 0
    const center = 7 - Math.abs(move.to.charCodeAt(0) - 100.5) - Math.abs(Number(move.to[1]) - 4.5)
    const score = capture + promotion - worstReply + center * 4 + random() * 24
    if (score > bestScore) {
      bestScore = score
      bestMove = move.lan
    }
  }
  return bestMove
}
