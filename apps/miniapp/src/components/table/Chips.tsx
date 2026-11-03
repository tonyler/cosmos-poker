// Casino chips drawn in CSS: a coloured disc with a dashed edge and an inlay.
// Colour and height grow with the amount, so a big pot looks big at a glance.

const COLORS = ['#e5e7eb', '#ef4444', '#22c55e', '#7c3aed', '#f59e0b'] as const
const STEPS = [25, 100, 500, 2_500] // top chip colour by amount

function topColor(amount: number): number {
  const i = STEPS.findIndex((s) => amount < s)
  return i === -1 ? COLORS.length - 1 : i
}

export function chipCount(amount: number): number {
  if (amount <= 0) return 0
  return Math.max(1, Math.min(5, Math.ceil(Math.log10(amount + 1) * 1.4) - 1))
}

export function Chip({ color, size = 14 }: { color: string; size?: number }) {
  return (
    <div style={{
      width: size,
      height: size,
      borderRadius: '50%',
      background: color,
      border: `${Math.max(2, Math.round(size / 7))}px dashed rgba(255,255,255,0.9)`,
      boxSizing: 'border-box',
      boxShadow: 'inset 0 0 0 2px rgba(0,0,0,0.18), 0 1px 2px rgba(0,0,0,0.55)',
    }} />
  )
}

/** A short pile of chips, lowest chip at the bottom. */
export function ChipStack({ amount, size = 14 }: { amount: number; size?: number }) {
  const n = chipCount(amount)
  const top = topColor(amount)
  const step = Math.round(size / 4.5)
  return (
    <div aria-hidden style={{ position: 'relative', width: size, height: size + (n - 1) * step, flexShrink: 0 }}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} style={{ position: 'absolute', left: 0, bottom: i * step }}>
          <Chip color={COLORS[Math.max(0, top - (n - 1 - i)) % COLORS.length]!} size={size} />
        </div>
      ))}
    </div>
  )
}
