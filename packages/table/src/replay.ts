import type { GameEvent, TableConfig, TableState, PlayerAction, Card } from './types.js'
import { createTable, applyAction } from './table.js'

export function replay(events: GameEvent[], config: TableConfig): TableState {
  // Extract dealt cards from events for deterministic replay
  const dealtCards: Card[][] = []
  for (const event of events) {
    if (event.type === 'cards_dealt') {
      dealtCards.push(event.payload.cards as Card[])
    }
  }

  // Use dealt cards to bypass shuffling
  const startTime = events[0]?.at ?? 0
  let state = createTable(config, startTime, dealtCards.length > 0 ? dealtCards : undefined)

  for (const event of events) {
    if (event.type === 'action') {
      const action: PlayerAction = {
        userId: event.userId!,
        action: event.payload.action as PlayerAction['action'],
        amount: event.payload.amount as number | undefined,
      }
      const result = applyAction(state, action, event.at)
      if (result.ok) state = result.state
    }
  }

  return state
}
