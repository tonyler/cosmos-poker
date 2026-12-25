import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProfileSettings } from '../src/screens/ProfileSettings.js'
import { useStore } from '../src/store/index.js'

const ADDRESS = 'cosmos1exyxrpp3afkf4a2n5xp3ert63d46rdmhlsqrya'

afterEach(() => {
  cleanup()
  useStore.setState(useStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('copies the exact donation address from one quiet row', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  render(<ProfileSettings />)

  const row = screen.getByRole('button', { name: /Support MEOW/ })
  expect(row).toHaveTextContent('cosmos1ex…qrya')
  fireEvent.click(row)

  await waitFor(() => expect(useStore.getState().toast?.message).toBe('Donation address copied'))
  expect(writeText).toHaveBeenCalledWith(ADDRESS)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows the whole address when the clipboard is unavailable', async () => {
  vi.stubGlobal('navigator', {})
  render(<ProfileSettings />)

  fireEvent.click(screen.getByRole('button', { name: /Support MEOW/ }))

  expect(await screen.findByText(ADDRESS)).toBeInTheDocument()
})
