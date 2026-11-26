import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_VIEW } from '../src/lib/fixtures.js'
import { pokerSound } from '../src/lib/sound.js'
import { TableSound } from '../src/lib/tableSound.js'

describe('live table audio', () => {
  const now = 10_000
  const mine = {
    ...MOCK_VIEW,
    sittingOut: false,
    actingUserId: MOCK_VIEW.myUserId,
    actingDeadline: now + 12_000,
  }
  const opponentTurn = { ...mine, actingUserId: 'opponent' }
  let sound: TableSound
  let play: ReturnType<typeof vi.spyOn<typeof pokerSound, 'play'>>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    document.title = 'Poker'
    play = vi.spyOn(pokerSound, 'play').mockReturnValue(true)
    sound = new TableSound()
  })

  afterEach(() => {
    sound.reconnect()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('alerts and warns once even when snapshots repeat or the deadline is extended', () => {
    sound.snapshot(mine, 10)
    sound.snapshot(mine, 10)
    vi.advanceTimersByTime(6_000)
    sound.snapshot({ ...mine, actingDeadline: now + 14_000 }, 10)
    vi.advanceTimersByTime(2_000)
    expect(play.mock.calls).toEqual([['turn', 'alerts']])
    expect(document.title).toBe('Your turn · Poker')
    vi.advanceTimersByTime(1_000)
    sound.snapshot(mine, 10)
    expect(play.mock.calls).toEqual([['turn', 'alerts'], ['warning', 'alerts']])
    vi.advanceTimersByTime(4_000)
    expect(document.title).toBe('Poker')
  })

  it('plays a confirmed personal timeout once and cancels the warning', () => {
    sound.snapshot(mine, 10)
    const expiration = {
      type: 'action', seq: 10, userId: mine.myUserId, at: now,
      payload: { action: 'fold', automatic: 'timeout' },
    }
    sound.event(expiration)
    sound.event(expiration)
    vi.advanceTimersByTime(12_000)
    expect(play.mock.calls).toEqual([['turn', 'alerts'], ['timeout', 'alerts']])
  })

  it('uses ordinary table effects for manual actions and sitting-out checks', () => {
    sound.snapshot(opponentTurn, 10)
    sound.event({ type: 'action', seq: 10, userId: 'opponent', at: now, payload: { action: 'raise' } })
    sound.event({
      type: 'action', seq: 11, userId: mine.myUserId, at: now,
      payload: { action: 'check', automatic: 'sitting_out' },
    })
    expect(play.mock.calls).toEqual([['raise', 'table'], ['check', 'table']])
  })

  it('keeps the current turn across reconnect without replaying table history', () => {
    sound.snapshot(mine, 10)
    sound.reconnect()
    sound.event({ type: 'action', seq: 9, userId: 'opponent', at: now, payload: { action: 'raise' } })
    sound.snapshot(mine, 10)
    expect(play.mock.calls).toEqual([['turn', 'alerts']])
  })

  it('retries a live turn when a gesture unlocks the browser audio', () => {
    play.mockReturnValueOnce(false)
    sound.snapshot(mine, 10)
    sound.refreshTurn()
    sound.refreshTurn()
    expect(play.mock.calls).toEqual([['turn', 'alerts'], ['turn', 'alerts']])
  })
})

it('announces audio readiness when a prefixed browser context starts out running', async () => {
  const ready = vi.fn()
  window.addEventListener('poker-audio-ready', ready)
  vi.stubGlobal('AudioContext', undefined)
  vi.stubGlobal('webkitAudioContext', class {
    state = 'running'
    destination = {}
    createGain() {
      return { gain: { value: 0 }, connect: vi.fn() }
    }
  })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No audio files in jsdom')))
  vi.resetModules()

  try {
    const { pokerSound: freshSound } = await import('../src/lib/sound.js')
    await freshSound.unlock()
    await freshSound.unlock()
    expect(ready).toHaveBeenCalledTimes(1)
  } finally {
    window.removeEventListener('poker-audio-ready', ready)
    vi.unstubAllGlobals()
  }
})
