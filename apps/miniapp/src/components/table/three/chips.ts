// How a number of chips is drawn, as plain numbers.

export type ChipColor = 'ink' | 'teal' | 'coral' | 'ivory'

/** A readable handful of chips for an amount: biggest first, never a tower. */
export function chipBreakdown(amount: number, bigBlind: number, cap = 16): ChipColor[] {
  const unit = Math.max(1, bigBlind)
  const values: [number, ChipColor][] = [[unit * 20, 'ink'], [unit * 5, 'teal'], [unit, 'coral'], [unit / 2, 'ivory']]
  const out: ChipColor[] = []
  let left = amount
  for (const [value, color] of values) {
    while (left >= value && out.length < cap) {
      out.push(color)
      left -= value
    }
  }
  if (!out.length && amount > 0) out.push('ivory')
  return out
}
