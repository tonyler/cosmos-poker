import type { PlayerState, Pot, Card } from './types.js'
// @ts-ignore - pokersolver has no great types
import pokersolver from 'pokersolver'
// @ts-ignore
const { Hand } = pokersolver

/**
 * Build pot structure from player investments using iterate-and-consume algorithm.
 * Folded players contribute chips but cannot win.
 */
export function buildPots(players: PlayerState[]): Pot[] {
  const rem = players
    .filter(p => p.totalInvested > 0)
    .map(p => ({
      userId: p.userId,
      rem: p.totalInvested,
      folded: p.status === 'folded' || p.status === 'eliminated',
    }))
  const pots: Pot[] = []

  while (rem.some(p => p.rem > 0)) {
    const active = rem.filter(p => p.rem > 0)
    const cap = Math.min(...active.map(p => p.rem))

    let amount = 0
    const eligible: string[] = []
    for (const p of rem) {
      const take = Math.min(p.rem, cap)
      if (take > 0) {
        amount += take
        p.rem -= take
        if (!p.folded) eligible.push(p.userId)
      }
    }

    if (amount > 0) {
      if (eligible.length === 0 && pots.length > 0) {
        // Edge case: all eligible players folded — chips go to prev pot
        pots[pots.length - 1].amount += amount
      } else {
        pots.push({ amount, eligiblePlayers: eligible })
      }
    }
  }

  return pots
}

/**
 * Award pots to winners. Returns map of userId -> chips won.
 * Odd chips from split pots go to the first eligible seat left of button.
 */
export function awardPots(
  pots: Pot[],
  players: PlayerState[],
  communityCards: Card[],
  buttonSeatIndex: number,
): Map<string, number> {
  const winnings = new Map<string, number>()

  // Seat order starting left of button (for odd chip assignment)
  const sortedByPosition = [...players].sort((a, b) => {
    const aPos = (a.seatIndex - buttonSeatIndex - 1 + 100) % 100
    const bPos = (b.seatIndex - buttonSeatIndex - 1 + 100) % 100
    return aPos - bPos
  })

  for (const pot of pots) {
    if (pot.eligiblePlayers.length === 0) continue

    const eligible = pot.eligiblePlayers
      .map(uid => players.find(p => p.userId === uid))
      .filter((p): p is PlayerState => p !== undefined)

    let winners: PlayerState[]

    if (eligible.length === 1) {
      winners = eligible
    } else {
      // Evaluate hands with pokersolver
      const hands = eligible.map(p => ({
        player: p,
        hand: Hand.solve([...p.holeCards, ...communityCards]),
      }))
      const bestHands = Hand.winners(hands.map(h => h.hand))
      winners = hands.filter(h => bestHands.includes(h.hand)).map(h => h.player)
    }

    const share = Math.floor(pot.amount / winners.length)
    const remainder = pot.amount % winners.length

    for (const w of winners) {
      winnings.set(w.userId, (winnings.get(w.userId) ?? 0) + share)
    }

    // Odd chip to first eligible winner by position (left of button)
    if (remainder > 0) {
      const firstByPosition = sortedByPosition.find(p => winners.some(w => w.userId === p.userId))
      if (firstByPosition) {
        winnings.set(firstByPosition.userId, (winnings.get(firstByPosition.userId) ?? 0) + remainder)
      }
    }
  }

  return winnings
}
