import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { Seat } from '../src/components/table/Seat.js'
import { ActionBar } from '../src/components/table/ActionBar.js'
import { CommunityCards } from '../src/components/table/CommunityCards.js'
import { Pot } from '../src/components/table/MotionLayer.js'
import { emptyCue } from '../src/components/table/director.js'
import { makeGeometry, seatPercents } from '../src/components/table/geometry.js'
import { getDisplayedPotTotal } from '../src/lib/pot.js'
import type { ClientView, ClientPlayerView } from '../src/types.js'

// Helper to check no ATOM branding text in rendered output
function hasAtomBranding(container: HTMLElement): boolean {
  const text = container.innerHTML
  // Check for the text "ATOM" (case-insensitive) but allow svg aria-hidden elements
  // We check the textContent which ignores hidden aria elements
  const textContent = container.textContent ?? ''
  return /atom/i.test(textContent)
}

function makeView(overrides: Partial<ClientView> = {}): ClientView {
  return {
    sngId: 'sng_test',
    handNumber: 1,
    myUserId: 'usr_001',
    myHoleCards: [],
    communityCards: [],
    players: [],
    pots: [{ amount: 500, eligiblePlayers: [] }],
    potTotal: 500,
    currentBet: 0,
    actingUserId: 'usr_001',
    actingDeadline: Date.now() + 30000,
    street: 'river',
    legalActions: [{ action: 'fold' }, { action: 'call', minAmount: 400 }],
    minRaise: 200,
    blindLevel: { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMs: 300000 },
    buttonSeat: 1,
    levelEndsAt: Date.now() + 240000,
    turnTimeoutMs: 30000,
    status: 'running',
    finishPlacements: [],
    ...overrides,
  }
}

function makePlayer(overrides: Partial<ClientPlayerView> = {}): ClientPlayerView {
  return {
    userId: 'usr_001',
    seatIndex: 0,
    stack: 1500,
    currentBet: 0,
    status: 'active',
    isActing: false,
    role: null,
    ...overrides,
  }
}

describe('Table components - no ATOM branding', () => {
  it('includes current-street bets in the displayed pot', () => {
    const view = makeView({
      pots: [{ amount: 500, eligiblePlayers: [] }],
      players: [
        makePlayer({ userId: 'usr_001', currentBet: 100 }),
        makePlayer({ userId: 'usr_002', currentBet: 100 }),
        makePlayer({ userId: 'usr_003', currentBet: 50 }),
      ],
      potTotal: 750,
    })

    expect(getDisplayedPotTotal(view)).toBe(750)
  })

  it('Seat with stack 1500 does not render ATOM text', () => {
    const view = makeView()
    const player = makePlayer({ stack: 1500 })
    const { container } = render(
      <Seat
        player={player}
        isMe={false}
        view={view}
        nameMap={{ usr_001: 'Alice' }}
      />,
    )

    // Stack should show as plain number
    expect(container.textContent).toContain('1,500')
    // Must NOT contain ATOM text
    expect(hasAtomBranding(container)).toBe(false)
  })

  it('ActionBar with call action shows "Call 400" without ATOM', () => {
    const view = makeView({
      legalActions: [{ action: 'fold' }, { action: 'call', minAmount: 400 }],
    })
    const onAction = vi.fn()
    const { container, getByTestId } = render(
      <ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />,
    )

    // Button text correct
    expect(getByTestId('action-call').textContent).toBe('Call 400')
    // No ATOM branding in the entire action bar
    expect(hasAtomBranding(container)).toBe(false)
  })

  it('CommunityCards and the pot render plain numbers, no ATOM', () => {
    const { container } = render(<CommunityCards cards={['2h', '7d', 'Qc']} handNumber={1} />)
    expect(container.querySelectorAll('[role="img"]')).toHaveLength(3)
    expect(hasAtomBranding(container)).toBe(false)

    const view = makeView({ potTotal: 800 })
    const geo = makeGeometry(390, 640, seatPercents(view.players, view.myUserId), view.players.length, view.myUserId)
    const pot = render(<Pot view={view} cue={emptyCue()} geo={geo} />)
    expect(pot.getByTestId('pot').textContent).toContain('800')
    expect(hasAtomBranding(pot.container)).toBe(false)
  })

  it('Seat with folded status shows Folded not ATOM', () => {
    const view = makeView()
    const player = makePlayer({ status: 'folded', stack: 0 })
    const { container } = render(
      <Seat player={player} isMe={false} view={view} nameMap={{}} />,
    )

    expect(container.textContent).toContain('Folded')
    expect(hasAtomBranding(container)).toBe(false)
  })

  it('Seat with allin status shows All-In not ATOM', () => {
    const view = makeView()
    const player = makePlayer({ status: 'allin', stack: 0 })
    const { container } = render(
      <Seat player={player} isMe={false} view={view} nameMap={{}} />,
    )

    expect(container.textContent).toContain('All-In')
    expect(hasAtomBranding(container)).toBe(false)
  })

  it('ActionBar shows no buttons when not my turn - no ATOM', () => {
    const view = makeView({ actingUserId: 'usr_002' })
    const onAction = vi.fn()
    const { container } = render(
      <ActionBar view={view} wsStatus="connected" onAction={onAction} seq={1} />,
    )

    expect(hasAtomBranding(container)).toBe(false)
  })
})
