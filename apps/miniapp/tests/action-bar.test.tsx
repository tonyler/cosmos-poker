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

  it('does not offer actions when it is another player’s turn', () => {
    const view = makeView(
      [{ action: 'fold' }, { action: 'check' }],
      'usr_002', // someone else's turn
    )
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    expect(screen.queryByTestId('pre-action-bar')).not.toBeInTheDocument()
    expect(screen.queryByTestId('action-fold')).not.toBeInTheDocument()
  })

  it('renders all-in button with amount', () => {
    const view = makeView([{ action: 'fold' }, { action: 'allin', minAmount: 1500 }])
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    expect(screen.getByTestId('action-allin')).toBeInTheDocument()
    expect(screen.getByTestId('action-allin')).toHaveTextContent('All In 1,500')
  })

  it('sizes in totals and sends the chips to add', () => {
    const view = makeView([{ action: 'fold' }, { action: 'raise', minAmount: 100, maxAmount: 2_000 }])
    view.players[0]!.currentBet = 100
    view.players[1]!.currentBet = 100
    view.potTotal = 700
    const onAction = vi.fn()
    render(<ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />)

    fireEvent.click(screen.getByTestId('action-raise'))
    fireEvent.click(screen.getByRole('button', { name: /^Pot/ }))
    // Amounts are totals: 100 in front of me, so a 700 pot raise adds 600.
    fireEvent.click(screen.getByRole('button', { name: /^Raise to 700/ }))
    expect(onAction).toHaveBeenCalledWith('raise', 600)
  })

  it('folds in one tap when facing a bet, and asks first when checking is free', () => {
    const onAction = vi.fn(() => true)
    const { unmount } = render(<ActionBar view={makeView([{ action: 'fold' }, { action: 'call', minAmount: 20 }])} wsStatus="connected" onAction={onAction} seq={1} />)
    fireEvent.click(screen.getByTestId('action-fold'))
    expect(onAction).toHaveBeenCalledWith('fold', undefined)
    unmount()

    onAction.mockClear()
    render(<ActionBar view={makeView([{ action: 'fold' }, { action: 'check' }])} wsStatus="connected" onAction={onAction} seq={1} />)
    fireEvent.click(screen.getByTestId('action-fold'))
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('action-fold'))
    expect(onAction).toHaveBeenCalledWith('fold', undefined)
  })

  it('shows pending state immediately after action and re-enables on new seq', () => {
    const view = makeView([{ action: 'fold' }, { action: 'check' }])
    const onAction = vi.fn(() => true)
    const { rerender } = render(
      <ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />,
    )

    fireEvent.click(screen.getByTestId('action-fold'))
    fireEvent.click(screen.getByTestId('action-fold'))
    expect(screen.queryByTestId('action-fold')).not.toBeInTheDocument()
    expect(screen.getByText('Action sent…')).toBeInTheDocument()

    // New seq from server clears pending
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

    // Click confirm without blurring — must submit 450, not the stale slider value
    fireEvent.click(screen.getByRole('button', { name: /^Raise to/ }))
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
