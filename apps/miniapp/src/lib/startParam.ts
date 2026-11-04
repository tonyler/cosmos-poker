import type { SngInfo, Screen } from '../types.js'

export interface RouteDecision {
  screen: Screen
  opts?: { sngId?: string; tableId?: string }
  toast?: string
}

/**
 * Determine which screen to show based on the fetched SNG (or null on 404/error).
 * Pure function — easy to test without mocking the store.
 */
export function resolveStartParam(sng: SngInfo | null): RouteDecision {
  if (!sng) {
    return { screen: 'lobby', toast: 'That game has finished' }
  }
  if (sng.parentId) return { screen: 'waiting', opts: { sngId: sng.parentId } }
  if (sng.startsAt) return { screen: 'waiting', opts: { sngId: sng.id } }
  if (sng.status === 'open' || sng.status === 'starting') {
    return { screen: 'waiting', opts: { sngId: sng.id } }
  }
  if (sng.status === 'running' && sng.myRegistered) {
    return { screen: 'table', opts: { sngId: sng.id, tableId: sng.id } }
  }
  return { screen: 'lobby', toast: 'That game has finished' }
}
