import type { ComponentType } from 'react'
import type { IconName } from '../lounge/icons.js'
import type { LoungeView } from '../lounge/scene.js'
import type { Screen } from '../types.js'

/** Everything the app needs to know about one board game. To add a game, write
 * one module like `poker.ts` and list it in `registry.ts`. Its own screens are
 * named `game:<id>` or `game:<id>-<step>`. */
export interface GameModule {
  id: string
  /** On the lobby tab. */
  label: string
  icon: IconName
  /** Lobby headline; its last word gets the colour. */
  title: string
  supportsBots: boolean
  supportsWagers: boolean
  /** The game's rows in the lobby. */
  Lobby: ComponentType<{ paidOpen: boolean }>
  /** 3D lounge camera while its lobby is open. */
  view: LoungeView
  screens: Partial<Record<Screen, ComponentType>>
  /** Screens that keep the lounge behind them, with their camera. */
  loungeScreens: Partial<Record<Screen, LoungeView>>
}
