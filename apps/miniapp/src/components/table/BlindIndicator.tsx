import { useState, useEffect } from 'react'
import type { BlindLevel } from '../../types.js'
import { T } from '../../lib/tokens.js'

interface BlindIndicatorProps {
  blindLevel: BlindLevel
  levelEndsAt: number
}

function formatCountdown(ms: number): string {
  if (ms <= 0) return '0:00'
  const totalSec = Math.ceil(ms / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

export function BlindIndicator({ blindLevel, levelEndsAt }: BlindIndicatorProps) {
  const [remaining, setRemaining] = useState(() => Math.max(0, levelEndsAt - Date.now()))

  useEffect(() => {
    setRemaining(Math.max(0, levelEndsAt - Date.now()))
    const id = setInterval(() => {
      setRemaining(Math.max(0, levelEndsAt - Date.now()))
    }, 1000)
    return () => clearInterval(id)
  }, [levelEndsAt])

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 2,
      }}
    >
      <div
        style={{
          fontFamily: T.mono,
          fontSize: 13,
          fontWeight: 500,
          color: T.textSecondary,
        }}
      >
        {blindLevel.smallBlind}/{blindLevel.bigBlind}
      </div>
      <div
        style={{
          fontFamily: T.mono,
          fontSize: 11,
          color: T.textDim,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {formatCountdown(remaining)}
      </div>
    </div>
  )
}
