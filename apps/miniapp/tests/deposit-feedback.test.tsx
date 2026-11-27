import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from '../src/App.js'
import { api } from '../src/lib/api.js'
import { MOCK_ME } from '../src/lib/fixtures.js'
import { depositWithKeplr } from '../src/lib/keplr.js'
import { Wallet } from '../src/screens/Wallet.js'
import { useStore } from '../src/store/index.js'

vi.hoisted(() => vi.stubEnv('DEV', false))

vi.mock('framer-motion', async (importOriginal) => ({
  ...await importOriginal<typeof import('framer-motion')>(),
  useReducedMotion: () => true,
}))

vi.mock('../src/lib/api.js', () => ({
  api: { config: vi.fn(), me: vi.fn(), sngs: vi.fn() },
}))

vi.mock('../src/lib/keplr.js', () => ({
  depositWithKeplr: vi.fn(),
  keplr: () => undefined,
  savedSession: { get: () => 'test-session', clear: vi.fn() },
}))

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('confirms the transfer separately from the refreshed available balance', async () => {
  vi.useFakeTimers()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const player = { ...MOCK_ME, walletAddress: 'cosmos1player', balanceUatom: '0', availableBalanceUatom: '0' }
  useStore.setState({ screen: 'wallet' })
  vi.mocked(api.me).mockResolvedValue(player)
  vi.mocked(api.sngs).mockResolvedValue([])
  vi.mocked(api.config).mockResolvedValue({
    chainId: 'cosmoshub-4', denom: 'uatom', bech32Prefix: 'cosmos',
    rpcUrl: 'https://rpc.example.com', depositAddress: 'cosmos1destination',
  })
  let confirmDeposit!: (hash: string) => void
  vi.mocked(depositWithKeplr).mockReturnValue(new Promise((resolve) => { confirmDeposit = resolve }))

  await act(async () => { render(<App />) })
  fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '1.25' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Deposit with Keplr' })) })
  expect(screen.getByRole('button', { name: 'Confirm in Keplr…' })).toBeDisabled()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  vi.mocked(api.me).mockClear()
  await act(async () => { confirmDeposit('TX_HASH') })
  const dialog = within(screen.getByRole('dialog', { name: 'Transfer confirmed' }))
  expect(dialog.getByText('1.25 ATOM confirmed on Cosmos Hub. Your available balance updates once the app credits the transfer.')).toBeVisible()
  expect(api.me).toHaveBeenCalledWith('test-session')
  expect(useStore.getState().me?.balanceUatom).toBe('0')

  vi.mocked(api.me).mockResolvedValue({ ...player, balanceUatom: '1250000', availableBalanceUatom: '1250000' })
  await act(async () => { await vi.advanceTimersByTimeAsync(1_500) })
  expect(dialog.getByText('1.25', { exact: true })).toBeVisible()
  expect(within(screen.getByRole('status', { name: 'Wallet balance' })).getByText('1.25', { exact: true })).toBeVisible()
  expect(useStore.getState().me?.availableBalanceUatom).toBe('1250000')

  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Done' })) })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('blocks excessive precision and tells the player to check wallet activity when the outcome is unknown', async () => {
  useStore.setState({ me: { ...MOCK_ME, walletAddress: 'cosmos1player' } })
  vi.mocked(depositWithKeplr).mockRejectedValue(new Error('RPC response lost after submit'))
  render(<Wallet />)

  const amount = screen.getByPlaceholderText('0')
  const deposit = screen.getByRole('button', { name: 'Deposit with Keplr' })
  fireEvent.change(amount, { target: { value: '1.0000001' } })
  fireEvent.click(deposit)
  expect(screen.getByRole('alert')).toHaveTextContent('up to 6 decimal places')
  expect(depositWithKeplr).not.toHaveBeenCalled()

  fireEvent.change(amount, { target: { value: '1' } })
  await act(async () => { fireEvent.click(deposit) })
  expect(screen.getByRole('alert')).toHaveTextContent('Check your wallet activity before trying again')
  expect(screen.queryByText('RPC response lost after submit')).not.toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('shows the required memo alongside the address QR and handles unavailable clipboard access', async () => {
  useStore.setState({ me: MOCK_ME })
  render(<Wallet />)

  expect(screen.getByTitle('Cosmos Hub deposit address')).toBeInTheDocument()
  expect(screen.getByText('Memo (required)')).toBeVisible()
  expect(screen.getByText(MOCK_ME.memoCode)).toBeVisible()
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0]!) })
  expect(screen.getByRole('alert')).toHaveTextContent('Select and copy the text manually')
})
