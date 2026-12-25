import { lazy } from 'react'
import { PokerLobby } from '../components/lobby/PokerLobby.js'
import { WaitingRoom } from '../screens/WaitingRoom.js'
import type { GameModule } from './types.js'

export const poker: GameModule = {
  id: 'poker',
  label: 'Poker',
  icon: 'spade',
  title: 'Pull up a chair.',
  supportsBots: true,
  supportsWagers: true,
  Lobby: PokerLobby,
  view: 'poker',
  screens: {
    waiting: WaitingRoom,
    // Lazy, so the table, QR code and animations stay out of the first bundle.
    table: lazy(() => import('../screens/TableScreen.js').then(m => ({ default: m.TableScreen }))),
    result: lazy(() => import('../screens/Result.js').then(m => ({ default: m.Result }))),
    'hand-history': lazy(() => import('../screens/HandHistory.js').then(m => ({ default: m.HandHistory }))),
  },
  loungeScreens: { waiting: 'poker-wait' },
}
