import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { lazy, Suspense } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { App } from '../src/App.js'
import { ScreenBoundary, ScreenLoading } from '../src/lounge/ScreenBoundary.js'
import { useStore } from '../src/store/index.js'

vi.mock('../src/lib/api.js', () => ({
  api: {
    config: vi.fn(() => new Promise(() => {})),
    me: vi.fn(() => new Promise(() => {})),
    sngs: vi.fn(() => new Promise(() => {})),
    sng: vi.fn(() => new Promise(() => {})),
  },
  ApiError: class extends Error {},
}))
vi.mock('../src/lib/chessApi.js', () => ({
  chessApi: { listMatches: vi.fn(() => new Promise(() => {})), match: vi.fn(() => new Promise(() => {})) },
}))
vi.mock('../src/lib/socket.js', () => ({
  SocketManager: class { send() { return true } destroy() {} },
}))

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  sessionStorage.clear()
  vi.restoreAllMocks()
})

const go = (...args: Parameters<ReturnType<typeof useStore.getState>['setScreen']>) =>
  act(() => useStore.getState().setScreen(...args))

it('mounts the next screen at once, also after the game tab has changed', async () => {
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Chess' }))

  // No waitFor: a screen that waits for the old one to leave can stay blank for good.
  go('connect')
  expect(screen.getByRole('button', { name: /Look around/ })).toBeInTheDocument()
  expect(screen.queryByRole('navigation', { name: 'Game' })).toBeNull()

  go('lobby')
  expect(screen.getByRole('navigation', { name: 'Game' })).toBeInTheDocument()
})

it('follows lobby, waiting room and table in quick succession', async () => {
  render(<App />)
  await screen.findByRole('button', { name: 'Chess' })

  go('waiting', { sngId: 'mine' })
  expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
  go('table', { sngId: 'mine', tableId: 'mine' })
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  // The table's code is lazy: something is on screen while it arrives.
  expect(screen.getByRole('status')).toBeInTheDocument()
  expect(await screen.findByText('Connecting…', {}, { timeout: 5000 })).toBeInTheDocument()

  act(() => useStore.getState().setChessMatch('match'))
  go('chess-waiting')
  expect(screen.getByRole('button', { name: /Cancel match/ })).toBeInTheDocument()
})

it('shows that a screen is loading', () => {
  const Slow = lazy(() => new Promise<never>(() => {}))
  render(<Suspense fallback={<ScreenLoading />}><Slow /></Suspense>)
  expect(screen.getByRole('status')).toHaveTextContent('Loading…')
})

const broken = (message: string) => lazy(() => Promise.reject(new TypeError(message)))
const show = (Screen: ReturnType<typeof broken>, reload: () => void) => render(
  <ScreenBoundary reload={reload}>
    <Suspense fallback={<ScreenLoading />}><Screen /></Suspense>
  </ScreenBoundary>,
)

it('reloads once for code a deploy has replaced, then leaves it to the player', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useStore.setState({ screen: 'table' })
  const reload = vi.fn()
  const gone = 'Failed to fetch dynamically imported module: /app/TableScreen-old.js'

  show(broken(gone), reload)
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load")
  expect(reload).toHaveBeenCalledTimes(1)

  cleanup()
  show(broken(gone), reload)
  await screen.findByRole('alert')
  expect(reload).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: /Retry/ }))
  expect(reload).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: /Lobby/ }))
  expect(useStore.getState().screen).toBe('lobby')
})

it('never reloads by itself for an ordinary error', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const reload = vi.fn()
  show(broken('x is not a function'), reload)
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(reload).not.toHaveBeenCalled()
})
