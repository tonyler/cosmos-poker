import { chess } from './chess.js'
import { poker } from './poker.js'
import type { GameModule } from './types.js'

/** The board games of MEOW, in lobby tab order. */
export const GAMES: readonly GameModule[] = [poker, chess]

export const gameById = (id: string) => GAMES.find((game) => game.id === id) ?? GAMES[0]
