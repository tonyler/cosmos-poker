// The push-your-chips gesture, as plain numbers. A push only ever proposes a
// legal action and amount; nothing is sent until the player confirms it.
import type { LegalAction } from '../../../types.js'

export interface Push { action: 'call' | 'bet' | 'raise' | 'allin'; amount: number }

function parts(legal: LegalAction[]) {
  const find = (...names: string[]) => legal.find((a) => names.includes(a.action))
  return { call: find('call'), sized: find('bet', 'raise'), allin: find('allin') }
}

/** The smallest and largest number of chips a push can mean, or null if none. */
export function pushRange(legal: LegalAction[]): { low: number; high: number } | null {
  const { call, sized, allin } = parts(legal)
  const low = call?.minAmount ?? sized?.minAmount ?? allin?.minAmount ?? 0
  const high = sized?.maxAmount ?? Math.max(allin?.minAmount ?? 0, call?.minAmount ?? 0)
  return high > 0 ? { low, high } : null
}

/** The legal action closest to the chips pushed. */
export function snapPush(legal: LegalAction[], chips: number): Push | null {
  const { call, sized, allin } = parts(legal)
  const callAmount = call?.minAmount ?? 0
  if (chips <= 0) return null
  if (sized) {
    const min = sized.minAmount ?? 0
    const max = sized.maxAmount ?? min
    if (call && chips < (callAmount + min) / 2) return { action: 'call', amount: callAmount }
    return { action: sized.action as Push['action'], amount: Math.round(Math.min(max, Math.max(min, chips))) }
  }
  const shove = allin?.minAmount ?? 0
  if (shove > callAmount && (!call || chips >= (callAmount + shove) / 2)) return { action: 'allin', amount: shove }
  return call ? { action: 'call', amount: callAmount } : null
}

/**
 * Drag distance (0..1 of the full travel) to chips. Quadratic, so small bets
 * are easy to aim and the last bit of the drag goes all the way in.
 */
export function amountFromDrag(fraction: number, low: number, high: number, step: number): number {
  const f = Math.min(1, Math.max(0, fraction))
  if (f >= 1) return high
  const raw = low + (high - low) * f * f
  const rounded = step > 0 ? Math.round(raw / step) * step : Math.round(raw)
  return Math.min(high, Math.max(low, rounded))
}

/** How hard the chips were flung, 0 (slid) to 1 (launched), from the last moments of the drag. */
export function throwPower(samples: { x: number; y: number; t: number }[]): number {
  const release = samples[samples.length - 1]
  if (!release) return 0
  // The last moment the finger actually moved. Holding still before letting go is a gentle push.
  let end = samples.length - 1
  while (end > 0 && samples[end]!.x === samples[end - 1]!.x && samples[end]!.y === samples[end - 1]!.y) end--
  const last = samples[end]!
  if (release.t - last.t > 120) return 0
  // A busy phone may report few moves, so always look back at least one.
  const recent = samples.findIndex((s) => last.t - s.t <= 120)
  const first = samples[Math.max(0, Math.min(recent, end - 1))]!
  const ms = last.t - first.t
  if (ms < 8) return 0
  const speed = Math.hypot(last.x - first.x, Math.min(0, last.y - first.y)) / ms
  return Math.min(1, Math.max(0, (speed - 0.35) / 1.6))
}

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
