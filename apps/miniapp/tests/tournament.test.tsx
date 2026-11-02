import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WaitingRoom } from '../src/screens/WaitingRoom.js'
import { api } from '../src/lib/api.js'
import { useStore } from '../src/store/index.js'
import type { SngInfo } from '../src/types.js'

const event: SngInfo = {
  id: 'event-1',
  buyIn: '1000000',
  fee: '50000',
  maxPlayers: 60,
  registeredCount: 42,
  status: 'checkin',
  tournamentType: 'event',
  myRegistered: true,
  myCheckedIn: false,
  registrationClosesAt: '2030-01-01T10:00:00.000Z',
  checkinOpensAt: '2030-01-01T10:00:00.000Z',
  checkinClosesAt: '2030-01-01T10:05:00.000Z',
  scheduledStartAt: '2030-01-01T10:05:00.000Z',
}

beforeEach(() => {
  useStore.setState({ token: 'test-token', sngId: event.id, tableId: null, screen: 'waiting', toast: null })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Tournament miniapp flow', () => {
  it('shows the paid-entry check-in state and sends a check-in request', async () => {
    const getEvent = vi.spyOn(api, 'sng').mockResolvedValue(event)
    const checkIn = vi.spyOn(api, 'checkIn').mockResolvedValue({ ok: true })
    render(<WaitingRoom />)

    await screen.findByRole('button', { name: 'Check in to play' })
    expect(screen.getByText(/Your entry is paid/)).toBeInTheDocument()
    expect(screen.getByText('42 / 60')).toBeInTheDocument()
    expect(screen.getByText(/Check-in:/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Check in to play' }))
    await waitFor(() => expect(checkIn).toHaveBeenCalledWith('test-token', event.id))
    expect(getEvent).toHaveBeenCalledWith('test-token', event.id)
  })

  it('serializes all four tournament schedule fields when creating an event', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(event), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const input = {
      buyInAtom: '1', maxPlayers: 60,
      registrationClosesAt: '2030-01-01T10:00:00.000Z',
      checkinOpensAt: '2030-01-01T10:00:00.000Z',
      checkinClosesAt: '2030-01-01T10:05:00.000Z',
      scheduledStartAt: '2030-01-01T10:05:00.000Z',
      phases: [{ maxPlayersPerTable: 6, advanceCount: 0 }],
    }
    await api.createTournament('test-token', input)

    expect(fetchMock).toHaveBeenCalledWith('/api/sngs/tournament', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
    }))
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string)
    expect(body).toMatchObject(input)
  })

  it('keeps an advancing player in a phase-wait state until a new table is assigned', async () => {
    vi.spyOn(api, 'sng').mockResolvedValue({ ...event, status: 'running', tournamentProgress: 'advanced_waiting' })
    vi.spyOn(api, 'activeTournamentTable').mockRejectedValue(new Error('next phase not ready'))
    render(<WaitingRoom />)

    await screen.findByText('You advanced!')
    expect(screen.getByText(/We’ll seat you as soon as every table/)).toBeInTheDocument()
  })
})
