import { lazy } from 'react'
import { ChessLobby } from '../components/chess/ChessLobby.js'
import type { GameModule } from './types.js'

export const chess: GameModule = {
  id: 'chess',
  label: 'Chess',
  icon: 'knight',
  title: 'Your move.',
  supportsBots: true,
  supportsWagers: true,
  Lobby: ChessLobby,
  view: 'chess',
  screens: {
    'chess-waiting': lazy(() => import('../screens/ChessWaiting.js').then(m => ({ default: m.ChessWaiting }))),
    chess: lazy(() => import('../screens/ChessScreen.js').then(m => ({ default: m.ChessScreen }))),
    'chess-result': lazy(() => import('../screens/ChessResult.js').then(m => ({ default: m.ChessResult }))),
  },
  loungeScreens: { 'chess-waiting': 'chess-wait' },
}
