import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/lib/api.js'
import { MOCK_ME } from '../src/lib/fixtures.js'
import { Wallet } from '../src/screens/Wallet.js'
import { useStore } from '../src/store/index.js'
import type { WithdrawalRow } from '../src/types.js'

vi.mock('../src/lib/api.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/lib/api.js')>()
  return {
    ...original,
    api: { withdrawals: vi.fn(), ledger: vi.fn(), gameHistory: vi.fn(), createWithdrawal: vi.fn() },
  }
})

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.resetAllMocks()
})

const destination = 'cosmos1connectedwallet'

function openWithdrawal() {
  useStore.setState({ token: 'test-session', me: { ...MOCK_ME, walletAddress: destination, withdrawalsEnabled: true } })
  render(<Wallet />)
  fireEvent.click(screen.getByRole('button', { name: 'Withdraw', exact: true }))
  fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '1.25' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review withdrawal' }))
}

it('shows the full amount and fee policy before submitting and tracks the pending transfer', async () => {
  const withdrawal: WithdrawalRow = {
    id: 'withdrawal-1', amountUatom: '1250000', feeUatom: '2500', netUatom: '1250000',
    toAddress: destination, status: 'requested', createdAt: '2026-11-27T11:00:00Z',
  }
  vi.mocked(api.createWithdrawal).mockResolvedValue(withdrawal)
  vi.mocked(api.ledger).mockResolvedValue({ entries: [], nextCursor: null })
  vi.mocked(api.gameHistory).mockResolvedValue([])
  let refreshHistory!: (withdrawals: WithdrawalRow[]) => void
  vi.mocked(api.withdrawals).mockReturnValue(new Promise((resolve) => { refreshHistory = resolve }))

  openWithdrawal()
  expect(screen.getByRole('heading', { name: 'Review withdrawal' })).toHaveFocus()
  expect(screen.getByText('1.25 ATOM')).toBeVisible()
  expect(screen.getByText('Paid by ATOM Poker')).toBeVisible()
  expect(api.createWithdrawal).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm withdrawal' })) })
  expect(api.createWithdrawal).toHaveBeenCalledWith('test-session', '1250000', destination, expect.any(String))
  expect(screen.getByText(/· Queued/)).toBeVisible()
  await act(async () => { refreshHistory([{ ...withdrawal, status: 'confirmed' }]) })
  expect(screen.getByText(/· Sent/)).toBeVisible()
  expect(screen.queryByText(/· Queued/)).not.toBeInTheDocument()
})

it('retries the same reviewed withdrawal with the original idempotency key after an unknown outcome', async () => {
  vi.mocked(api.createWithdrawal).mockRejectedValue(new Error('Internal gateway error 12345'))
  openWithdrawal()

  const confirm = screen.getByRole('button', { name: 'Confirm withdrawal' })
  await act(async () => { fireEvent.click(confirm) })
  expect(screen.getByRole('alert')).toHaveTextContent('Check History or retry the same request')
  expect(screen.queryByText(/Internal gateway error/)).not.toBeInTheDocument()
  await act(async () => { fireEvent.click(confirm) })
  expect(api.createWithdrawal).toHaveBeenCalledTimes(2)
  expect(vi.mocked(api.createWithdrawal).mock.calls[1]).toEqual(vi.mocked(api.createWithdrawal).mock.calls[0])
})
