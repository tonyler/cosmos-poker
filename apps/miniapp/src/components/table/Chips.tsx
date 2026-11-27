// 2.5D extruded casino chips: elliptical top face, inlaid dashes, cylindrical
// shaded side edge, and cast shadow on the felt.
const CHIPS = [
  { top: '#f1f5f9', edge: '#94a3b8', stripe: '#475569' }, // < 25  (ivory)
  { top: '#ef4444', edge: '#991b1b', stripe: '#fee2e2' }, // < 100 (crimson)
  { top: '#10b981', edge: '#065f46', stripe: '#d1fae5' }, // < 500 (emerald)
  { top: '#2b5f8a', edge: '#183a57', stripe: '#dbeafe' }, // < 2500 (royal blue)
  { top: '#f59e0b', edge: '#92400e', stripe: '#fef3c7' }, // 2500+ (gold)
] as const

const STEPS = [25, 100, 500, 2_500]

function topColor(amount: number): number {
  const i = STEPS.findIndex((s) => amount < s)
  return i === -1 ? CHIPS.length - 1 : i
}

function chipCount(amount: number): number {
  if (amount <= 0) return 0
  return Math.max(1, Math.min(5, Math.ceil(Math.log10(amount + 1) * 1.4) - 1))
}

function Chip({ palette, size = 16, base = false }: { palette: (typeof CHIPS)[number]; size?: number; base?: boolean }) {
  const faceH = Math.round(size * 0.72)
  const depth = Math.max(2, Math.round(size * 0.2))
  return (
    <div style={{
      position: 'relative',
      width: size,
      height: faceH + depth,
      filter: base ? 'drop-shadow(0 3px 3px rgba(0,0,0,0.65))' : undefined,
    }}>
      {/* Cylindrical 3D side edge */}
      <div style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: depth,
        height: faceH,
        borderRadius: '50%',
        background: `linear-gradient(90deg, ${palette.edge} 0%, ${palette.top} 45%, ${palette.edge} 100%)`,
        boxShadow: 'inset 0 -1px 1px rgba(0,0,0,0.35)',
      }} />
      {/* Top elliptical clay face */}
      <div style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        height: faceH,
        borderRadius: '50%',
        background: `radial-gradient(circle at 38% 32%, ${palette.top} 0%, ${palette.edge} 145%)`,
        border: `${Math.max(1.5, Math.round(size / 8))}px dashed ${palette.stripe}`,
        boxSizing: 'border-box',
        boxShadow: 'inset 0 0 0 2px rgba(0,0,0,0.22), inset 0 1px 1px rgba(255,255,255,0.45)',
      }} />
    </div>
  )
}

/** A physical 2.5D stack of chips, lowest chip at the bottom. */
export function ChipStack({ amount, size = 16 }: { amount: number; size?: number }) {
  const n = chipCount(amount)
  const top = topColor(amount)
  const faceH = Math.round(size * 0.72)
  const depth = Math.max(2, Math.round(size * 0.2))
  const step = Math.max(3, Math.round(size * 0.24))
  return (
    <div aria-hidden style={{ position: 'relative', width: size, height: faceH + depth + (n - 1) * step, flexShrink: 0 }}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} style={{ position: 'absolute', left: 0, bottom: i * step }}>
          <Chip palette={CHIPS[Math.max(0, top - (n - 1 - i)) % CHIPS.length]!} size={size} base={i === 0} />
        </div>
      ))}
    </div>
  )
}
