import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GAMES, gameById } from '../src/games/registry.js'
import { api, type ChainConfig } from '../src/lib/api.js'
import { chessApi } from '../src/lib/chessApi.js'
import { Lobby } from '../src/screens/Lobby.js'
import { useStore } from '../src/store/index.js'

beforeEach(() => {
  vi.spyOn(api, 'config').mockResolvedValue({} as ChainConfig)
  vi.spyOn(api, 'sngs').mockResolvedValue([])
  vi.spyOn(chessApi, 'listMatches').mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.restoreAllMocks()
})

it('has one entry per game and no screen claimed twice', () => {
  expect(GAMES.map((game) => game.id)).toEqual(['poker', 'chess'])
  const screens = GAMES.flatMap((game) => Object.keys(game.screens))
  expect(new Set(screens).size).toBe(screens.length)
  for (const game of GAMES) {
    for (const screen of Object.keys(game.loungeScreens)) expect(game.screens).toHaveProperty(screen)
  }
  expect(gameById('nothing')).toBe(GAMES[0])
})

it('builds the lobby tabs, headline and rows from the registry', async () => {
  render(<Lobby />)
  const tabs = screen.getByRole('navigation', { name: 'Game' })
  expect(tabs).toHaveTextContent(GAMES.map((game) => game.label).join(''))
  expect(await screen.findByText('No open tables')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Chess' }))

  expect(screen.getByRole('heading', { name: 'Your move.' })).toBeInTheDocument()
  expect(await screen.findByText('No open matches')).toBeInTheDocument()
  expect(useStore.getState().lobbyGame).toBe('chess')
})
