import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type ChainConfig } from '../src/lib/api.js'
import { MOCK_ME } from '../src/lib/fixtures.js'
import { Lobby } from '../src/screens/Lobby.js'
import { useStore } from '../src/store/index.js'
import type { SngInfo } from '../src/types.js'

vi.mock('../src/lib/api.js', () => ({
  api: { config: vi.fn(), me: vi.fn(), sngs: vi.fn(), register: vi.fn(), createSng: vi.fn() },
}))

const free: SngInfo = {
  id: 'free', buyIn: '0', fee: '0', maxPlayers: 4, registeredCount: 1, status: 'open',
}
const paid: SngInfo = { ...free, id: 'paid', buyIn: '1000000', maxPlayers: 6 }
const config = (walletEscrowEnabled?: boolean) => ({ walletEscrowEnabled }) as ChainConfig

beforeEach(() => {
  useStore.setState({ token: 'session', me: MOCK_ME })
  vi.mocked(api.me).mockResolvedValue(MOCK_ME)
  vi.mocked(api.config).mockResolvedValue(config())
})

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.resetAllMocks()
})

it('filters by stakes and keeps paid tables closed until the server opens them', async () => {
  vi.mocked(api.sngs).mockResolvedValue([free, paid])
  render(<Lobby />)

  // The whole row is the control: the table row itself joins.
  expect(await screen.findByRole('button', { name: /Free.*Join/ })).toBeEnabled()
  expect(screen.getByRole('button', { name: /Not open yet/ })).toBeDisabled()

  fireEvent.click(screen.getByRole('button', { name: /^Stakes: All/ }))
  expect(screen.queryByRole('button', { name: /Not open yet/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Stakes: Free/ }))
  expect(screen.queryByRole('button', { name: /Free.*Join/ })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /New table/ }))
  expect(screen.getByText('Paid tables are not open yet')).toBeInTheDocument()
  expect(screen.queryByLabelText(/Buy-in in/)).toBeNull()
})

it('asks for the Keplr confirmation once when paid tables are open', async () => {
  vi.mocked(api.config).mockResolvedValue(config(true))
  vi.mocked(api.sngs).mockResolvedValue([paid])
  vi.mocked(api.register).mockReturnValue(new Promise(() => {}))
  render(<Lobby />)

  await waitFor(() => expect(screen.getByRole('button', { name: /Join/ })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: /Join/ }))

  // No popup: the row itself waits for Keplr, and the rest of the menu is locked.
  expect(screen.getByText('Waiting for Keplr…')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: /Join/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Chess' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /New table/ })).toBeDisabled()
  expect(api.register).toHaveBeenCalledTimes(1)
})

it('creates a free table and opens its waiting room', async () => {
  vi.mocked(api.sngs).mockResolvedValue([])
  vi.mocked(api.createSng).mockResolvedValue({ ...free, id: 'mine' })
  render(<Lobby />)

  await screen.findByText('No open tables')
  fireEvent.click(screen.getByRole('button', { name: /New table/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Create table' }))

  await waitFor(() => expect(useStore.getState().screen).toBe('waiting'))
  expect(api.createSng).toHaveBeenCalledWith('session', '0', true, 6)
  expect(useStore.getState().sngId).toBe('mine')
})

const createTable = async () => {
  render(<Lobby />)
  await screen.findByText('No open tables')
  fireEvent.click(screen.getByRole('button', { name: /New table/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Create table' }))
}

it('goes straight to the table when the new game is already running', async () => {
  vi.mocked(api.sngs).mockResolvedValue([])
  vi.mocked(api.createSng).mockResolvedValue({ ...free, id: 'bots', status: 'running' })
  const seen: string[] = []
  const stop = useStore.subscribe((s) => seen.push(s.screen))
  await createTable()

  await waitFor(() => expect(useStore.getState().screen).toBe('table'))
  stop()
  expect(useStore.getState().tableId).toBe('bots')
  expect(seen).not.toContain('waiting')
})

it('never pulls a seated player back to the waiting room', async () => {
  vi.mocked(api.sngs).mockResolvedValue([])
  let answer: (sng: SngInfo) => void = () => {}
  vi.mocked(api.createSng).mockReturnValue(new Promise((resolve) => { answer = resolve }))
  await createTable()

  // The app's poll seats the player before the create request answers.
  useStore.getState().setScreen('table', { sngId: 'mine', tableId: 'mine' })
  answer({ ...free, id: 'mine' })
  await waitFor(() => expect(useStore.getState().paying).toBe(false))
  await new Promise((resolve) => setTimeout(resolve))
  expect(useStore.getState().screen).toBe('table')
})

it('goes straight to the table when joining starts the game', async () => {
  vi.mocked(api.sngs).mockResolvedValue([free])
  vi.mocked(api.register).mockResolvedValue({ started: true })
  render(<Lobby />)

  fireEvent.click(await screen.findByRole('button', { name: /Join/ }))

  await waitFor(() => expect(useStore.getState().screen).toBe('table'))
  expect(useStore.getState().tableId).toBe('free')
})

it('sends a signed-out player to the sign-in screen instead of joining', async () => {
  useStore.setState({ token: null, me: null })
  vi.mocked(api.sngs).mockResolvedValue([free])
  render(<Lobby />)

  fireEvent.click(await screen.findByRole('button', { name: /Join/ }))

  expect(useStore.getState().screen).toBe('connect')
  expect(api.register).not.toHaveBeenCalled()
})

it('shows retry after a failed load and refreshes tables after a failed join', async () => {
  vi.mocked(api.sngs)
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce([free])
    .mockResolvedValue([])
  vi.mocked(api.register).mockRejectedValue(new Error('Table is full'))
  render(<Lobby />)

  expect(screen.getByText('Loading lobby…')).toBeVisible()
  fireEvent.click(await screen.findByRole('button', { name: /Retry/ }))
  fireEvent.click(await screen.findByRole('button', { name: /Join/ }))

  expect(await screen.findByText('No open tables')).toBeVisible()
  expect(api.sngs).toHaveBeenCalledTimes(3)
  expect(useStore.getState().screen).toBe('lobby')
  expect(useStore.getState().toast?.message).toBe('Table is full')
})

it('greets a first visit with no popup, only a GitHub row that opens a new tab', async () => {
  useStore.setState({ token: null, me: null })
  vi.mocked(api.sngs).mockResolvedValue([])
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  render(<Lobby />)

  await screen.findByText('No open tables')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: /money/i })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /GitHub/ }))
  expect(open).toHaveBeenCalledWith('https://github.com/tonyler/cosmos-poker', '_blank', 'noopener,noreferrer')
  open.mockRestore()
})
