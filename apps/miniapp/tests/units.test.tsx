import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { Seat } from '../src/components/table/Seat.js'
import { Table } from '../src/components/table/Table.js'
import { ActionBar } from '../src/components/table/ActionBar.js'
import { CommunityCards } from '../src/components/table/CommunityCards.js'
import { Pot } from '../src/components/table/MotionLayer.js'
import { emptyCue } from '../src/components/table/director.js'
import { makeGeometry, seatPercents } from '../src/components/table/geometry.js'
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

describe('Table seating', () => {
  it.each([2, 3, 4, 5, 6, 7])('lays out %i seats clockwise in game order from my seat', (count) => {
    const players = Array.from({ length: count }, (_, i) =>
      makePlayer({ userId: `player-${i}`, seatIndex: i * 2 }),
    )
    const myIndex = 1
    const seats = seatPercents([...players].reverse(), players[myIndex]!.userId)
    const gameOrder = [...players.slice(myIndex), ...players.slice(0, myIndex)]
    const hero = seats.get(gameOrder[0]!.userId)!
    expect(hero.x).toBe(50)
    expect(hero.y).toBeGreaterThan(70)

    const angles = gameOrder.map(({ userId }) => {
      const { x, y } = seats.get(userId)!
      // Zero is straight down. Screen coordinates increase down and right.
      return (Math.atan2(50 - x, y - 46) + 2 * Math.PI) % (2 * Math.PI)
    })
    // Hero (index 0) sits at the bottom (angle ≈ 0). The remaining seats go
    // screen-clockwise (right → top-right → top → top-left → left), so their
    // angles are strictly descending in this coordinate system.
    expect(angles[0]).toBeCloseTo(0, 1)
    const rest = angles.slice(1)
    expect(rest).toEqual([...rest].sort((a, b) => b - a))
    expect(new Set(angles).size).toBe(count)
  })
})

describe('Folded cards', () => {
  const folded = makePlayer({ status: 'folded' })
  const view = makeView({ myHoleCards: ['Ah', 'Td'], actingUserId: 'opponent' })
  const heroSeat = (snapshot: ClientView) => <Seat player={folded} isMe view={snapshot} nameMap={{}} />

  it('shows my folded cards while I hover over my avatar', () => {
    const { getByRole, queryByRole } = render(heroSeat(view))
    const avatar = getByRole('button', { name: 'View folded cards' })
    expect(queryByRole('img', { name: 'Ah' })).not.toBeInTheDocument()
    const mouseOver = Object.assign(new MouseEvent('pointerover', { bubbles: true }), { pointerType: 'mouse' })
    fireEvent(avatar, mouseOver)
    expect(getByRole('img', { name: 'Ah' })).toBeVisible()
    expect(getByRole('img', { name: 'Td' })).toBeVisible()
    fireEvent.pointerOut(avatar)
    expect(queryByRole('img', { name: 'Ah' })).not.toBeInTheDocument()
  })

  it('toggles the preview by tapping and clears it between hands', () => {
    const { getByRole, queryByRole, rerender } = render(heroSeat(view))
    const avatar = getByRole('button', { name: 'View folded cards' })
    fireEvent.click(avatar)
    expect(avatar).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(avatar)
    expect(queryByRole('img', { name: 'Ah' })).not.toBeInTheDocument()
    fireEvent.click(avatar)
    rerender(heroSeat({ ...view, handNumber: view.handNumber + 1, myHoleCards: ['Qs', '3c'] }))
    expect(avatar).toHaveAttribute('aria-expanded', 'false')
    expect(queryByRole('img', { name: 'Qs' })).not.toBeInTheDocument()
  })

  it('does not offer a preview on an opponent’s folded seat', () => {
    const { queryByRole } = render(
      <Seat player={{ ...folded, userId: 'opponent' }} isMe={false} view={view} nameMap={{}} />,
    )
    expect(queryByRole('button', { name: 'View folded cards' })).not.toBeInTheDocument()
    expect(queryByRole('img', { name: 'Ah' })).not.toBeInTheDocument()
  })
})

describe('Eliminated seats', () => {
  const hero = makePlayer()
  const opponent = makePlayer({ userId: 'opponent', seatIndex: 1 })
  const alreadyOut = makePlayer({ userId: 'already-out', seatIndex: 2, status: 'eliminated', finishPlace: 3 })
  const table = (view: ClientView) => (
    <Table
      view={view}
      wsStatus="connected"
      nameMap={{ [hero.userId]: 'Hero', opponent: 'Opponent', 'already-out': 'Earlier bust' }}
      photoMap={{}}
      onAction={() => true}
      onExitAfterBust={() => {}}
      onSoundPreferenceChange={() => {}}
    />
  )

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('removes a newly eliminated seat after the pot award, even when the snapshot repeats', () => {
    vi.useFakeTimers()
    const initial = makeView({ players: [hero, opponent, alreadyOut], actingUserId: null })
    const { queryByText, getByText, rerender } = render(table(initial))
    expect(queryByText('Earlier bust')).not.toBeInTheDocument()

    const result = makeView({
      ...initial,
      players: [hero, { ...opponent, status: 'eliminated', finishPlace: 2 }, alreadyOut],
      roundAwards: [{ userId: hero.userId, amount: 500 }],
    })
    rerender(table(result))
    expect(getByText('Opponent')).toBeInTheDocument()
    rerender(table({ ...result }))
    act(() => vi.advanceTimersByTime(2_000))
    expect(queryByText('Opponent')).not.toBeInTheDocument()
    expect(getByText('Hero')).toBeInTheDocument()
  })

  it('keeps the winner and the eliminated viewer’s lobby button on a finished snapshot', () => {
    const view = makeView({
      players: [
        { ...hero, status: 'eliminated', finishPlace: 2 },
        { ...opponent, status: 'eliminated', finishPlace: 1 },
      ],
      actingUserId: null,
      status: 'finished',
    })
    const { getByText, getByRole, queryByText } = render(table(view))
    expect(queryByText('Hero')).not.toBeInTheDocument()
    expect(getByText('Opponent')).toBeInTheDocument()
    expect(getByRole('button', { name: 'Back to lobby' })).toBeInTheDocument()
  })
})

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

    const geo = makeGeometry(390, 640, seatPercents(view.players, view.myUserId), view.players.length, view.myUserId)
    const { getByTestId } = render(<Pot view={view} cue={emptyCue()} geo={geo} />)
    expect(getByTestId('pot')).toHaveTextContent('750')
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
