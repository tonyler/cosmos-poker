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
        gap: 1,
        padding: '6px 10px',
        borderRadius: 12,
        background: T.glass,
        border: `1px solid ${T.border}`,
        boxShadow: T.shadowPill,
      }}
    >
      <div
        style={{
          fontFamily: T.mono,
          fontVariantNumeric: 'tabular-nums',
          fontSize: 13,
          fontWeight: 500,
          lineHeight: '16px',
          color: T.textPrimary,
        }}
      >
        {blindLevel.smallBlind}/{blindLevel.bigBlind}
      </div>
      <div
        style={{
          fontFamily: T.mono,
          fontVariantNumeric: 'tabular-nums',
          fontSize: 11,
          fontWeight: 400,
          lineHeight: '14px',
          color: T.textMuted,
        }}
      >
        {formatCountdown(remaining)}
      </div>
    </div>
  )
}
