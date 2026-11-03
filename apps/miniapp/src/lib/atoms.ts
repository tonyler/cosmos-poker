/** uatom string → ATOM with up to 6 decimals, trailing zeros trimmed. */
export function formatAtom(uatom: string): string {
  const n = BigInt(uatom)
  const whole = n / 1_000_000n
  const frac = n % 1_000_000n
  const fracStr = frac.toString().padStart(6, '0').replace(/0+$/, '')
  return fracStr ? `${whole}.${fracStr}` : `${whole}`
}

const SUFFIX = ['th', 'st', 'nd', 'rd']
/** 1 → "1st", 12 → "12th", 22 → "22nd". */
export const ordinal = (n: number) => n + (SUFFIX[((n % 100) - 20) % 10] ?? SUFFIX[n % 100] ?? 'th')
