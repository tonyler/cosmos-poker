import { useState, useEffect } from 'react'
import { T } from '../../lib/tokens.js'

interface TimerRingProps {
  deadline: number | null
  timeoutMs: number
  size?: number
  showSeconds?: boolean
}

function ringColor(fraction: number): string {
  if (fraction > 0.5) return T.green
  if (fraction > 0.25) return T.amber
  return T.red
}

export function TimerRing({ deadline, timeoutMs, size = 48, showSeconds = true }: TimerRingProps) {
  const [remaining, setRemaining] = useState<number>(() =>
    deadline ? Math.max(0, deadline - Date.now()) : timeoutMs,
  )

  useEffect(() => {
    setRemaining(deadline ? Math.max(0, deadline - Date.now()) : timeoutMs)
    if (!deadline) return
    const id = setInterval(() => {
      setRemaining(Math.max(0, deadline - Date.now()))
    }, 100)
    return () => clearInterval(id)
  }, [deadline, timeoutMs])

  const fraction = deadline ? remaining / timeoutMs : 1
  const clamped = Math.min(1, Math.max(0, fraction))

  const strokeWidth = 4
  const r = (size - strokeWidth) / 2 - 1
  const circumference = 2 * Math.PI * r
  const dashOffset = circumference * (1 - clamped)
  const color = ringColor(clamped)
  const secsLeft = Math.ceil(remaining / 1000)

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      style={{ transform: 'rotate(-90deg)' }}
    >
      {/* Track */}
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeOpacity={0.4}
        strokeWidth={strokeWidth}
      />
      {/* Progress */}
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        style={{ transition: 'stroke 0.3s ease' }}
      />
      {/* Seconds label: counter-rotate to keep text upright */}
      <text
        x={size / 2}
        y={size / 2}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={size * 0.28}
        fontFamily="Fredoka, sans-serif"
        fill="#fff"
        style={{ transform: `rotate(90deg)`, transformOrigin: `${size / 2}px ${size / 2}px` }}
      >
        {deadline && showSeconds ? secsLeft : ''}
      </text>
    </svg>
  )
}
