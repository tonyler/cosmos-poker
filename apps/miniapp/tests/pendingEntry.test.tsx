// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PendingEntry } from '../src/components/lobby/PendingEntry.js'
import { api, type PendingWalletTicket } from '../src/lib/api.js'
import { useStore } from '../src/store/index.js'

const ticket = { memo: 'M1', amountUatom: '10000', gameType: 'poker', gameId: 'g1' } as PendingWalletTicket

afterEach(() => { cleanup(); vi.restoreAllMocks(); useStore.setState({ token: null, paying: false }) })

it('offers to finish or cancel a pending entry, and cancels it', async () => {
  useStore.setState({ token: 'tok' })
  const pending = vi.spyOn(api, 'pendingWalletTicket').mockResolvedValue(ticket)
  const cancel = vi.spyOn(api, 'cancelWalletTicket').mockImplementation(async () => {
    pending.mockResolvedValue(null)
    return { ok: true }
  })
  render(<PendingEntry />)

  expect(await screen.findByRole('button', { name: /Confirm in Keplr.*0\.01/ })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: /Cancel entry/ }))

  expect(cancel).toHaveBeenCalledWith('tok', 'M1')
  await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  expect(useStore.getState().paying).toBe(false)
})

it('stays out of the way while another row is paying', async () => {
  useStore.setState({ token: 'tok', paying: true })
  const pending = vi.spyOn(api, 'pendingWalletTicket').mockResolvedValue(ticket)
  render(<PendingEntry />)

  await waitFor(() => expect(pending).toHaveBeenCalled())
  expect(screen.queryByRole('button')).toBeNull()
})
