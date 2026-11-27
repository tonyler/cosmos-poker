import { describe, it, expect } from 'vitest'
import { parseHands } from '../src/lib/handHistory.js'
import type { HandHistoryEvent } from '../src/types.js'

function e(seq: number, type: string, payload: Record<string, unknown>, userId?: string): HandHistoryEvent {
  return { seq, type, payload, userId, at: seq * 1000 }
}

describe('parseHands', () => {
  it('returns empty array for empty event log', () => {
    expect(parseHands([], 'alice')).toEqual([])
  })

  it('parses a single hand with my cards, community, winner, and elimination', () => {
    const events: HandHistoryEvent[] = [
      e(0, 'hand_start',    { handNumber: 1 }),
      e(1, 'cards_dealt',   { cards: ['Ah', 'Kd'] }, 'alice'),
      e(2, 'cards_dealt',   { cards: ['2c', '3s'] }, 'bob'),
      e(3, 'blinds_posted', { sb: { userId: 'alice', amount: 10 }, bb: { userId: 'bob', amount: 20 } }),
      e(4, 'action',        { action: 'call', amount: 10 }, 'alice'),
      e(5, 'action',        { action: 'check' }, 'bob'),
      e(6, 'street_start',  { street: 'flop', communityCards: ['Qh', 'Jh', 'Th'] }),
      e(7, 'street_start',  { street: 'turn', communityCards: ['Qh', 'Jh', 'Th', '9h'] }),
      e(8, 'street_start',  { street: 'river', communityCards: ['Qh', 'Jh', 'Th', '9h', '8h'] }),
      e(9, 'street_start',  { street: 'showdown', communityCards: ['Qh', 'Jh', 'Th', '9h', '8h'] }),
      e(10, 'pot_awarded',  { amount: 40, reason: 'showdown', handName: 'Royal Flush' }, 'alice'),
      e(11, 'player_eliminated', { finishPlace: 2 }, 'bob'),
      e(12, 'player_eliminated', { finishPlace: 1 }, 'alice'),
      e(13, 'table_finished', { placements: [] }),
    ]

    const hands = parseHands(events, 'alice')
    expect(hands).toHaveLength(1)
    const hand = hands[0]!
    expect(hand.handNumber).toBe(1)
    expect(hand.myCards).toEqual(['Ah', 'Kd'])
    expect(hand.communityCards).toEqual(['Qh', 'Jh', 'Th', '9h', '8h'])
    expect(hand.winners).toEqual([{ userId: 'alice', amount: 40, reason: 'showdown', handName: 'Royal Flush' }])
    expect(hand.eliminations).toEqual([{ userId: 'bob', place: 2 }, { userId: 'alice', place: 1 }])
  })

  it('does not capture opponent hole cards (redacted in live stream)', () => {
    const events: HandHistoryEvent[] = [
      e(0, 'hand_start', { handNumber: 1 }),
      e(1, 'cards_dealt', { cards: ['Ah', 'Kd'] }, 'alice'),
      e(2, 'cards_dealt', { cardCount: 2 }, 'bob'),  // redacted — only count
    ]
    const hand = parseHands(events, 'alice')[0]!
    expect(hand.myCards).toEqual(['Ah', 'Kd'])
  })

  it('handles multiple hands in one log', () => {
    const events: HandHistoryEvent[] = [
      e(0,  'hand_start',  { handNumber: 1 }),
      e(1,  'cards_dealt', { cards: ['Ah', 'Kd'] }, 'alice'),
      e(2,  'pot_awarded', { amount: 30, reason: 'all_other_players_folded' }, 'alice'),
      e(3,  'hand_start',  { handNumber: 2 }),
      e(4,  'cards_dealt', { cards: ['2c', '7h'] }, 'alice'),
      e(5,  'pot_awarded', { amount: 50, reason: 'showdown', handName: 'Pair' }, 'bob'),
    ]
    const hands = parseHands(events, 'alice')
    expect(hands).toHaveLength(2)
    expect(hands[0]!.handNumber).toBe(1)
    expect(hands[0]!.winners[0]!.reason).toBe('all_other_players_folded')
    expect(hands[1]!.handNumber).toBe(2)
    expect(hands[1]!.myCards).toEqual(['2c', '7h'])
    expect(hands[1]!.winners[0]!.userId).toBe('bob')
  })

  it('community cards update as streets are dealt', () => {
    const events: HandHistoryEvent[] = [
      e(0, 'hand_start', { handNumber: 1 }),
      e(1, 'street_start', { street: 'flop', communityCards: ['2h', '3d', '4c'] }),
      e(2, 'street_start', { street: 'turn', communityCards: ['2h', '3d', '4c', '5s'] }),
      e(3, 'street_start', { street: 'river', communityCards: ['2h', '3d', '4c', '5s', '6h'] }),
    ]
    const hand = parseHands(events, 'alice')[0]!
    expect(hand.communityCards).toEqual(['2h', '3d', '4c', '5s', '6h'])
  })

  it('ignores events before first hand_start', () => {
    const events: HandHistoryEvent[] = [
      e(0, 'room_started', {}),
      e(1, 'pot_awarded', { amount: 999 }, 'alice'),  // should be ignored
      e(2, 'hand_start', { handNumber: 1 }),
      e(3, 'cards_dealt', { cards: ['Ah', 'Kd'] }, 'alice'),
    ]
    const hands = parseHands(events, 'alice')
    expect(hands).toHaveLength(1)
    expect(hands[0]!.winners).toHaveLength(0)
    expect(hands[0]!.myCards).toEqual(['Ah', 'Kd'])
  })
})
