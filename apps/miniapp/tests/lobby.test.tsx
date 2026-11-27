import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../src/lib/api.js'
import { MOCK_ME } from '../src/lib/fixtures.js'
import { Lobby } from '../src/screens/Lobby.js'
import { useStore } from '../src/store/index.js'
import type { SngInfo } from '../src/types.js'

vi.mock('../src/lib/api.js', () => ({
  api: { me: vi.fn(), sngs: vi.fn(), register: vi.fn() },
}))

const free: SngInfo = {
  id: 'free', buyIn: '0', fee: '0', maxPlayers: 4, registeredCount: 1, status: 'open',
}
const paid: SngInfo = {
  ...free, id: 'paid', buyIn: '1000000', fee: '50000', maxPlayers: 6,
}

beforeEach(() => {
  const player = { ...MOCK_ME, availableBalanceUatom: '2000000' }
  useStore.setState({ token: 'session', me: player })
  vi.mocked(api.me).mockResolvedValue(player)
})

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.resetAllMocks()
})

it('filters both lobby lists by stakes and registers for the displayed table', async () => {
  vi.mocked(api.sngs).mockResolvedValue([
    free,
    paid,
    { ...paid, id: 'tournament', buyIn: '0', startsAt: '2027-01-01T14:00:00Z' },
  ])
  vi.mocked(api.register).mockResolvedValue({})
  render(<Lobby />)

  const filters = within(await screen.findByRole('group', { name: 'Filter by stakes' }))
  expect(filters.getByRole('button', { name: 'All stakes' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getAllByRole('button', { name: 'Register' })).toHaveLength(2)

  fireEvent.click(filters.getByRole('button', { name: 'Free' }))
  expect(screen.getByText('4-max Sit & Go')).toBeVisible()
  expect(screen.queryByText('6-max Sit & Go')).toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: /Tournaments/ }))
  expect(screen.getByText('No tournaments match this filter.')).toBeVisible()
  expect(screen.queryByText('No upcoming tournaments')).toBeNull()

  fireEvent.click(filters.getByRole('button', { name: 'ATOM' }))
  expect(screen.getByRole('button', { name: 'Register' })).toBeVisible()
  fireEvent.click(screen.getByRole('tab', { name: /Games/ }))
  expect(screen.getByText('6-max Sit & Go')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Register' }))

  await waitFor(() => expect(useStore.getState().screen).toBe('waiting'))
  expect(api.register).toHaveBeenCalledWith('session', 'paid')
  expect(useStore.getState().sngId).toBe('paid')
})

it('shows retry after a failed load and refreshes tables after a failed registration', async () => {
  vi.mocked(api.sngs)
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce([free])
    .mockResolvedValue([])
  vi.mocked(api.register).mockRejectedValue(new Error('Table is full'))
  render(<Lobby />)

  expect(screen.getByText('Loading lobby…')).toBeVisible()
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Register' }))

  expect(await screen.findByText('No open tables')).toBeVisible()
  expect(api.sngs).toHaveBeenCalledTimes(3)
  expect(useStore.getState().screen).toBe('lobby')
  expect(useStore.getState().toast?.message).toBe('Table is full')
})
