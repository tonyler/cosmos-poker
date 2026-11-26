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

const GAME_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A game link (`/poker/?game=<id>`), read once: the parameter is removed so a
 * reload opens wherever the player is now, not the old link. */
export function takeLinkedGame(location: { search: string; pathname: string; hash: string } = window.location): string | null {
  const params = new URLSearchParams(location.search)
  const id = params.get('game')
  if (id === null) return null
  params.delete('game')
  const rest = params.toString()
  try { window.history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`) } catch { /* not in a browser */ }
  return GAME_ID.test(id) ? id : null
}
