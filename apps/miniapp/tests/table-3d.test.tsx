import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ActionBar } from '../src/components/table/ActionBar.js'
import { TableMenu } from '../src/components/table/TableMenu.js'
import { amountFromDrag, chipBreakdown, pushRange, snapPush, throwPower } from '../src/components/table/three/push.js'
import { MOCK_VIEW } from '../src/lib/fixtures.js'

afterEach(cleanup)

const legal = MOCK_VIEW.legalActions // fold, call 100, raise 200..1450

describe('pushing chips', () => {
  it('only ever lands on an amount the server allows', () => {
    expect(pushRange(legal)).toEqual({ low: 100, high: 1450 })
    for (let chips = 1; chips <= 3000; chips += 7) {
      const push = snapPush(legal, chips)!
      if (push.action === 'call') expect(push.amount).toBe(100)
      else {
        expect(push.action).toBe('raise')
        expect(push.amount).toBeGreaterThanOrEqual(200)
        expect(push.amount).toBeLessThanOrEqual(1450)
      }
    }
  })

  it('offers nothing when only a check is possible', () => {
    expect(snapPush([{ action: 'fold' }, { action: 'check' }], 500)).toBeNull()
    expect(snapPush([], 500)).toBeNull()
  })

  it('reaches the whole stack at the end of the drag', () => {
    expect(amountFromDrag(0, 100, 1450, 50)).toBe(100)
    expect(amountFromDrag(2, 100, 1450, 50)).toBe(1450)
  })

  it('tells a slide from a flick, even with few move reports', () => {
    const slide = [{ x: 0, y: 400, t: 0 }, { x: 0, y: 340, t: 300 }, { x: 0, y: 280, t: 600 }]
    const flick = [{ x: 0, y: 400, t: 0 }, { x: 0, y: 250, t: 60 }, { x: 0, y: 100, t: 120 }]
    expect(throwPower(slide)).toBe(0)
    expect(throwPower(flick)).toBe(1)
    // Held still before letting go.
    expect(throwPower([...flick, { x: 0, y: 100, t: 600 }])).toBe(0)
    // A busy phone: moves further apart than the look-back window.
    expect(throwPower([{ x: 0, y: 600, t: 0 }, { x: 0, y: 200, t: 200 }])).toBe(1)
  })

  it('draws a readable handful of chips', () => {
    expect(chipBreakdown(1_000_000, 100).length).toBeLessThanOrEqual(16)
    expect(chipBreakdown(100, 100)).toEqual(['coral'])
  })
})

describe('action rows', () => {
  const bar = (extra: Partial<Parameters<typeof ActionBar>[0]> = {}) => (
    <ActionBar layout="rows" view={MOCK_VIEW} wsStatus="connected" seq={1} actionResultVersion={0} onAction={() => true} {...extra} />
  )

  it('sends a pushed amount only after OK', () => {
    const onAction = vi.fn(() => true)
    const onCommit = vi.fn()
    const { rerender } = render(bar({ onAction, onCommit }))
    rerender(bar({ onAction, onCommit, pushed: { action: 'raise', amount: 450, id: 1 } }))
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Raise by 450' }))
    expect(onAction).toHaveBeenCalledWith('raise', 450)
    expect(onCommit).toHaveBeenCalledOnce()
  })

  it('lets a push be taken back', () => {
    const onAction = vi.fn(() => true)
    const onPreview = vi.fn()
    render(bar({ onAction, onPreview, pushed: { action: 'call', amount: 100, id: 1 } }))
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
