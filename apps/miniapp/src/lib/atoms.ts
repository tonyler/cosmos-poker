/**
 * Parse bigint string to ATOM with 6 decimals
 */
export function formatAtom(uatom: string): string {
  const n = BigInt(uatom)
  const whole = n / 1_000_000n
  const frac = n % 1_000_000n
  const fracStr = frac.toString().padStart(6, '0').replace(/0+$/, '')
  return fracStr ? `${whole}.${fracStr}` : `${whole}`
}

/**
 * Format with ATOM symbol for display
 */
export function formatAtomDisplay(uatom: string): string {
  return `${formatAtom(uatom)} ATOM`
}
