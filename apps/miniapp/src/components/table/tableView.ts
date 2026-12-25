// Whether the table is drawn in 3D: the player's choice, if the device can.
import { useState } from 'react'

const KEY = 'meow:table-view'

export function canDraw3d() {
  return typeof WebGL2RenderingContext !== 'undefined' && typeof ResizeObserver !== 'undefined'
}

export function useTableView() {
  const [failed, setFailed] = useState(false)
  const [wanted, setWanted] = useState(() => {
    try {
      const saved = localStorage.getItem(KEY)
      if (saved) return saved === '3d'
    } catch {
      // Storage can be unavailable; fall through to the default.
    }
    return !(navigator as { connection?: { saveData?: boolean } }).connection?.saveData
  })
  const able = !failed && canDraw3d()
  return {
    /** null when 3D is not possible here. */
    view3d: able ? wanted : null,
    toggle() {
      setWanted(!wanted)
      try { localStorage.setItem(KEY, wanted ? '2d' : '3d') } catch {}
    },
    /** No WebGL after all: the flat table takes over. */
    fail: () => setFailed(true),
  }
}
