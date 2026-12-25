import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'framer-motion'
import { Poster } from './Poster.js'
import type { createLoungeScene, LoungeView } from './scene.js'
import './lounge.css'

/**
 * The 3D table behind every pre-game screen. three.js loads after first paint;
 * the drawn poster covers loading, data saving and browsers without WebGL.
 */
export function LoungeStage({ view }: { view: LoungeView }) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<ReturnType<typeof createLoungeScene> | null>(null)
  const latest = useRef(view)
  latest.current = view
  const still = useReducedMotion() ?? false
  const [live, setLive] = useState(false)

  useEffect(() => {
    const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData
    if (saveData || typeof WebGL2RenderingContext === 'undefined') return
    let cancelled = false
    const timer = setTimeout(() => {
      // The cards are painted on a canvas, so their font has to arrive first.
      void Promise.all([import('./scene.js'), document.fonts?.load('800 100px "Roboto Slab"').catch(() => [])]).then(([{ createLoungeScene }]) => {
        if (cancelled || !host.current) return
        scene.current = createLoungeScene(host.current, { view: latest.current, still, onLost: () => setLive(false) })
        setLive(true)
      }).catch(() => {}) // No WebGL: the poster stays.
    }, 80)
    return () => {
      cancelled = true
      clearTimeout(timer)
      scene.current?.dispose()
      scene.current = null
      setLive(false)
    }
  }, [still])

  useEffect(() => { scene.current?.setView(view) }, [view])

  return (
    <div className="lg-stage" data-live={live} aria-hidden>
      <Poster chess={view.startsWith('chess')} />
      <div ref={host} className="lg-canvas" />
    </div>
  )
}
