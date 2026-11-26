import { describe, it, expect } from 'vitest'
import { resolveStartParam, takeLinkedGame } from '../src/lib/startParam.js'
import type { SngInfo } from '../src/types.js'

function sng(overrides: Partial<SngInfo>): SngInfo {
  return {
    id: 'sng_1',
    buyIn: '1000000',
    fee: '50000',
    maxPlayers: 6,
    registeredCount: 3,
    status: 'open',
    ...overrides,
  }
}

describe('resolveStartParam', () => {
  it('null (404 / fetch error) -> lobby with toast', () => {
    const d = resolveStartParam(null)
    expect(d.screen).toBe('lobby')
    expect(d.toast).toBeTruthy()
  })

  it('status open -> waiting room for that sng', () => {
    const d = resolveStartParam(sng({ status: 'open' }))
    expect(d.screen).toBe('waiting')
    expect(d.opts?.sngId).toBe('sng_1')
    expect(d.toast).toBeUndefined()
  })

  it('status starting -> waiting room (registration window still open)', () => {
    const d = resolveStartParam(sng({ status: 'starting' }))
    expect(d.screen).toBe('waiting')
    expect(d.opts?.sngId).toBe('sng_1')
  })

  it('status running + registered -> table screen', () => {
    const d = resolveStartParam(sng({ status: 'running', myRegistered: true }))
    expect(d.screen).toBe('table')
    expect(d.opts?.sngId).toBe('sng_1')
    expect(d.opts?.tableId).toBe('sng_1')
    expect(d.toast).toBeUndefined()
  })

  it('status running + NOT registered -> lobby with toast', () => {
    const d = resolveStartParam(sng({ status: 'running', myRegistered: false }))
    expect(d.screen).toBe('lobby')
    expect(d.toast).toBeTruthy()
  })

  it('status finished -> lobby with toast', () => {
    const d = resolveStartParam(sng({ status: 'finished' }))
    expect(d.screen).toBe('lobby')
    expect(d.toast).toBeTruthy()
  })

  it('status cancelled -> lobby with toast', () => {
    const d = resolveStartParam(sng({ status: 'cancelled' }))
    expect(d.screen).toBe('lobby')
    expect(d.toast).toBeTruthy()
  })

  it('tournament -> its waiting room, whatever its status', () => {
    for (const status of ['open', 'running', 'finished'] as const) {
      const d = resolveStartParam(sng({ status, startsAt: '2026-11-04T20:00:00Z' }))
      expect(d).toEqual({ screen: 'waiting', opts: { sngId: 'sng_1' } })
    }
  })

  it('tournament table -> its tournament', () => {
    const d = resolveStartParam(sng({ status: 'running', parentId: 'tour_1' }))
    expect(d).toEqual({ screen: 'waiting', opts: { sngId: 'tour_1' } })
  })
})

describe('takeLinkedGame', () => {
  const id = '15f2533b-36f9-422c-98b8-adab2056768d'
  const at = (search: string) => ({ search, pathname: '/poker/', hash: '' })

  it('reads ?game=<id>', () => {
    expect(takeLinkedGame(at(`?game=${id}`))).toBe(id)
  })
  it('ignores a page without a link, or a link that is not a game id', () => {
    expect(takeLinkedGame(at(''))).toBeNull()
    expect(takeLinkedGame(at('?game=../../api/admin'))).toBeNull()
  })
})
