import type { Card, HandHistoryEvent } from '../types.js'

export interface HandSummary {
  handNumber: number
  myCards: Card[]
  communityCards: Card[]
  winners: { userId: string; amount: number; handName?: string; reason?: string }[]
  eliminations: { userId: string; place: number }[]
}

export function parseHands(events: HandHistoryEvent[], myUserId: string): HandSummary[] {
  const hands: HandSummary[] = []
  let current: HandSummary | null = null

  for (const e of events) {
    if (e.type === 'hand_start') {
      if (current) hands.push(current)
      current = {
        handNumber: (e.payload.handNumber as number) ?? hands.length + 1,
        myCards: [],
        communityCards: [],
        winners: [],
        eliminations: [],
      }
    }
    if (!current) continue

    if (e.type === 'cards_dealt' && e.userId === myUserId) {
      current.myCards = (e.payload.cards as Card[]) ?? []
    }
    if (e.type === 'street_start') {
      const cc = e.payload.communityCards as Card[] | undefined
      if (cc && cc.length > current.communityCards.length) {
        current.communityCards = cc
      }
    }
    if (e.type === 'pot_awarded' && e.userId) {
      current.winners.push({
        userId: e.userId,
        amount: e.payload.amount as number,
        handName: e.payload.handName as string | undefined,
        reason: e.payload.reason as string | undefined,
      })
    }
    if (e.type === 'player_eliminated' && e.userId) {
      current.eliminations.push({ userId: e.userId, place: e.payload.finishPlace as number })
    }
  }
  if (current) hands.push(current)
  return hands
}
