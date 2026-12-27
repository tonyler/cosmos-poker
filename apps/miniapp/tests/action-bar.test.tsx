import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ActionBar } from '../src/components/table/ActionBar.js'
import type { ClientView, LegalAction, WsStatus } from '../src/types.js'

function makeView(
  legalActions: LegalAction[],
  actingUserId: string = 'usr_001',
): ClientView {
  return {
    sngId: 'sng_test',
    handNumber: 1,
    myUserId: 'usr_001',
    myHoleCards: ['Ah', 'Kd'],
    communityCards: [],
    players: [
      {
        userId: 'usr_001',
        seatIndex: 0,
        stack: 1500,
        currentBet: 0,
        status: 'active',
        isActing: actingUserId === 'usr_001',
        role: null,
      },
      {
        userId: 'usr_002',
        seatIndex: 1,
        stack: 1500,
        currentBet: 0,
        status: 'active',
        isActing: actingUserId === 'usr_002',
        role: null,
      },
    ],
    pots: [{ amount: 500, eligiblePlayers: ['usr_001', 'usr_002'] }],
    potTotal: 500,
    currentBet: 0,
    actingUserId,
    actingDeadline: Date.now() + 30000,
    street: 'preflop',
    legalActions,
    minRaise: 100,
    blindLevel: { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMs: 300000 },
    buttonSeat: 1,
    levelEndsAt: Date.now() + 240000,
    turnTimeoutMs: 30000,
    status: 'running',
    finishPlacements: [],
  }
}

describe('ActionBar', () => {
  it('renders exactly fold and check buttons when given those actions', () => {
    const view = makeView([{ action: 'fold' }, { action: 'check' }])
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    expect(screen.getByTestId('action-fold')).toBeInTheDocument()
    expect(screen.getByTestId('action-check')).toBeInTheDocument()
    expect(screen.queryByTestId('action-call')).not.toBeInTheDocument()
    expect(screen.queryByTestId('action-raise')).not.toBeInTheDocument()
    expect(screen.queryByTestId('action-bet')).not.toBeInTheDocument()
    expect(screen.queryByTestId('action-allin')).not.toBeInTheDocument()
  })

  it('renders "Call 200" when given call action with minAmount 200, no check', () => {
    const view = makeView([{ action: 'fold' }, { action: 'call', minAmount: 200, maxAmount: 200 }])
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    expect(screen.getByTestId('action-call')).toBeInTheDocument()
    expect(screen.getByTestId('action-call')).toHaveTextContent('Call 200')
    expect(screen.queryByTestId('action-check')).not.toBeInTheDocument()
  })

  it('shows disconnected state when wsStatus is disconnected', () => {
    const view = makeView([{ action: 'fold' }, { action: 'check' }])
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="disconnected" onAction={onAction} seq={1} />)

    expect(screen.getByTestId('action-bar-disconnected')).toBeInTheDocument()
    expect(screen.queryByTestId('action-fold')).not.toBeInTheDocument()
    expect(screen.queryByTestId('action-check')).not.toBeInTheDocument()
  })

  function preActions() {
    const onAction = vi.fn(() => true)
    const waiting = makeView([], 'usr_002')
    const turn = makeView([{ action: 'fold' }, { action: 'check' }])
    const bar = (view: ClientView, seq: number, status: WsStatus = 'connected') =>
      <ActionBar view={view} wsStatus={status} onAction={onAction} seq={seq} />
    const { rerender } = render(bar(waiting, 1))
    return { onAction, waiting, turn, update: (view: ClientView, seq: number, status?: WsStatus) => rerender(bar(view, seq, status)) }
  }

  it('sends a queued fold exactly once, on the next legal turn even after a raise', () => {
    const { onAction, waiting, turn, update } = preActions()
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }))
    expect(screen.getByRole('button', { name: 'Fold' })).toHaveAttribute('aria-pressed', 'true')
    update({ ...waiting, currentBet: 200 }, 2)
    expect(onAction).not.toHaveBeenCalled()
    update({ ...turn, currentBet: 200 }, 3)
    expect(screen.getByText('Action sent…')).toBeInTheDocument()
    update(turn, 4)
    expect(onAction.mock.calls).toEqual([['fold', undefined]])
  })

  it('can change or cancel a preselection with a second tap', () => {
    const { onAction, turn, update } = preActions()
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByRole('button', { name: 'Fold' })).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))
    update(turn, 2)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('returns to manual controls if a queued check cannot be sent', () => {
    const { onAction, turn, update } = preActions()
    onAction.mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))
    update(turn, 2)
    expect(screen.getByTestId('action-check')).toBeInTheDocument()
    update(turn, 3)
    expect(onAction.mock.calls).toEqual([['check', undefined]])
  })

  it('never sends a call when the legal amount has changed', () => {
    const { onAction, waiting, turn, update } = preActions()
    update({ ...waiting, currentBet: 50 }, 2)
    fireEvent.click(screen.getByRole('button', { name: 'Call 50' }))
    update({ ...turn, currentBet: 100, legalActions: [{ action: 'call', minAmount: 100 }] }, 3)
    expect(onAction).not.toHaveBeenCalled()
    expect(screen.getByTestId('action-call')).toHaveTextContent('Call 100')
  })

  it('only sends a call at the selected price', () => {
    const { onAction, waiting, turn, update } = preActions()
    update({ ...waiting, currentBet: 50 }, 2)
    fireEvent.click(screen.getByRole('button', { name: 'Call 50' }))
    update({ ...turn, currentBet: 50, legalActions: [{ action: 'call', minAmount: 50 }] }, 3)
    expect(onAction.mock.calls).toEqual([['call', 50]])
  })

  it.each([
    ['new hand', { handNumber: 2 }],
    ['new street', { street: 'flop' }],
    ['new table', { sngId: 'another' }],
    ['sit out', { sittingOut: true }],
    ['increased price', { currentBet: 100 }],
    ['missing legal action', { legalActions: [{ action: 'fold' }] }],
    ['expired turn', { actingDeadline: 1 }],
  ] as const)('drops a queued check on %s', (_, change) => {
    const { onAction, turn, update } = preActions()
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))
    update({ ...turn, ...change } as ClientView, 2)
    update(turn, 3)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('drops the selection on disconnect and never retries it on reconnect', () => {
    const { onAction, waiting, turn, update } = preActions()
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }))
    update(waiting, 2, 'reconnecting')
    update(turn, 3)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('renders all-in button with amount', () => {
    const view = makeView([{ action: 'fold' }, { action: 'allin', minAmount: 1500 }])
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    expect(screen.getByTestId('action-allin')).toBeInTheDocument()
    expect(screen.getByTestId('action-allin')).toHaveTextContent('All In 1,500')
  })

  it('uses current-street bets for the Pot raise preset', () => {
    const view = makeView([{ action: 'fold' }, { action: 'raise', minAmount: 100, maxAmount: 2_000 }])
    view.players[0]!.currentBet = 100
    view.players[1]!.currentBet = 100
    view.potTotal = 700
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    fireEvent.click(screen.getByTestId('action-raise'))
    fireEvent.click(screen.getByRole('button', { name: /^Pot/ }))
    expect(screen.getByRole('button', { name: /^Raise by 700/ })).toBeInTheDocument()
  })

  it('folds on single click and re-enables actions on new seq', () => {
    const view = makeView([{ action: 'fold' }, { action: 'check' }])
    const onAction = vi.fn(() => true)
    const { rerender } = render(
      <ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />,
    )

    fireEvent.click(screen.getByTestId('action-fold'))
    expect(onAction.mock.calls).toEqual([['fold', undefined]])
    expect(screen.queryByTestId('action-fold')).not.toBeInTheDocument()
    expect(screen.getByText('Action sent…')).toBeInTheDocument()

    rerender(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={2} />)
    expect(screen.getByTestId('action-fold')).toBeInTheDocument()
    expect(screen.queryByText('Action sent…')).not.toBeInTheDocument()
  })

  it('confirm uses typed value even without blur (stale-amount fix)', () => {
    const view = makeView([{ action: 'raise', minAmount: 100, maxAmount: 2_000 }])
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    fireEvent.click(screen.getByTestId('action-raise'))

    // Type directly into the number input without blurring
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '450' } })

    // Click confirm without blurring: must submit 450, not the stale slider value
    fireEvent.click(screen.getByRole('button', { name: /^Raise by/ }))
    expect(onAction).toHaveBeenCalledWith('raise', 450)
  })

  it('does not stay pending when the action could not be sent', () => {
    const view = makeView([{ action: 'check' }])
    const onAction = vi.fn(() => false)
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    fireEvent.click(screen.getByTestId('action-check'))
    expect(screen.getByTestId('action-check')).toBeInTheDocument()
    expect(screen.queryByText('Action sent…')).not.toBeInTheDocument()
  })
})
