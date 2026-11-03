import { useEffect, useRef, useState } from 'react'
import { animate, useReducedMotion } from 'framer-motion'
import { MS, sec } from '../../lib/motion.js'

/**
 * A number that counts to its new value instead of jumping, after `delayMs`
 * (so a stack grows when the chips arrive, not before).
 */
export function AnimatedNumber({ value, delayMs = 0, durationMs = MS.count }: { value: number; delayMs?: number; durationMs?: number }) {
  const [shown, setShown] = useState(value)
  const shownRef = useRef(value)
  const reduce = useReducedMotion()

  useEffect(() => {
    const from = shownRef.current
    if (from === value) return
    const controls = animate(from, value, {
      duration: reduce ? 0 : sec(durationMs),
      delay: sec(delayMs),
      ease: [0.22, 0.61, 0.36, 1],
      onUpdate: (v) => {
        const n = Math.round(v)
        shownRef.current = n
        setShown(n)
      },
    })
    return () => controls.stop()
    // Only a new value starts a count; delay/duration belong to that change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  return <>{shown.toLocaleString()}</>
}
