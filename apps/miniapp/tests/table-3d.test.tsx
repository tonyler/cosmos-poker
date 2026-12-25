import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ActionBar } from '../src/components/table/ActionBar.js'
import { TableMenu } from '../src/components/table/TableMenu.js'
import { chipBreakdown } from '../src/components/table/three/chips.js'
import { MOCK_VIEW } from '../src/lib/fixtures.js'

afterEach(cleanup)

describe('chip piles', () => {
  it('draws a readable handful of chips', () => {
    expect(chipBreakdown(1_000_000, 100).length).toBeLessThanOrEqual(16)
    expect(chipBreakdown(100, 100)).toEqual(['coral'])
  })
})

describe('action rows', () => {
  const bar = (extra: Partial<Parameters<typeof ActionBar>[0]> = {}) => (
    <ActionBar layout="rows" view={MOCK_VIEW} wsStatus="connected" seq={1} actionResultVersion={0} onAction={() => true} {...extra} />
  )

  it('sends a sized raise only after OK', () => {
    const onAction = vi.fn(() => true)
    const onCommit = vi.fn()
    render(bar({ onAction, onCommit }))
    fireEvent.click(screen.getByTestId('action-raise'))
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Raise by 200' }))
    expect(onAction).toHaveBeenCalledWith('raise', 200)
    expect(onCommit).toHaveBeenCalledOnce()
  })

  it('takes the waiting chips back on cancel', () => {
    const onAction = vi.fn(() => true)
    const onPreview = vi.fn()
    render(bar({ onAction, onPreview }))
    fireEvent.click(screen.getByTestId('action-raise'))
    expect(onPreview).toHaveBeenLastCalledWith({ action: 'raise', amount: 200 })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onPreview).toHaveBeenLastCalledWith(null)
    expect(onAction).not.toHaveBeenCalled()
    expect(screen.getByTestId('action-fold')).toBeTruthy()
  })
})

describe('table menu', () => {
  const menu = (onEndGame?: () => void) => (
    <TableMenu blindLevel={MOCK_VIEW.blindLevel} levelEndsAt={null} view3d onToggleView={() => {}} onLog={() => {}} onSoundPreferenceChange={() => {}} onEndGame={onEndGame} />
  )

  it('keeps every entry as a row and closes before the next window opens', () => {
    const onEndGame = vi.fn()
    render(menu(onEndGame))
    expect(screen.queryByTestId('end-game-button')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Table menu' }))
    expect(screen.getByTestId('view-toggle').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByTestId('end-game-button'))
    expect(onEndGame).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('end-game-button')).toBeNull()
  })
})
