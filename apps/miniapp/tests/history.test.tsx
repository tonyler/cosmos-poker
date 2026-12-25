import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/lib/api.js'
import { Wallet } from '../src/screens/Wallet.js'
import { useStore } from '../src/store/index.js'
import type { GameHistoryItem } from '../src/types.js'

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.restoreAllMocks()
})

const won = {
  id: 'won', status: 'finished', finishPlace: 1, buyInUatom: '1000000', feeUatom: '0',
  payoutUatom: '3500000', registeredAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T11:00:00Z',
} as GameHistoryItem

it('shows each game with its net result', async () => {
  useStore.setState({ token: 'session' })
  vi.spyOn(api, 'gameHistory').mockResolvedValue([won, { ...won, id: 'free', buyInUatom: '0', finishPlace: 2, payoutUatom: null } as GameHistoryItem])
  render(<Wallet />)

  expect(await screen.findByText('Won')).toBeInTheDocument()
  expect(screen.getByText('+2.5')).toBeInTheDocument()
  expect(screen.getByText('2nd')).toBeInTheDocument()
  expect(screen.getByText('Free')).toBeInTheDocument()
})

it('says when the history cannot be loaded', async () => {
  useStore.setState({ token: 'session' })
  vi.spyOn(api, 'gameHistory').mockRejectedValue(new Error('offline'))
  render(<Wallet />)

  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load history")
})
