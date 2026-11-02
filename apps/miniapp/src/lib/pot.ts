import type { ClientView } from '../types.js'

/** The server supplies the full committed total, including dead antes. */
export function getDisplayedPotTotal(view: ClientView): number {
  return view.potTotal
}
