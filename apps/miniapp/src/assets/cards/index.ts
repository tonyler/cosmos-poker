/**
 * Maps engine card notation (e.g. 'Ah', 'Td', '2c', 'Ks') to SVG asset filenames
 * from the saulspatz/SVGCards Accessible/Vertical deck.
 *
 * Filename format: {suit}{rank}.svg  e.g. heartAce.svg, diamond10.svg
 */

const RANK: Record<string, string> = {
  A: 'Ace', '2': '2', '3': '3', '4': '4', '5': '5',
  '6': '6', '7': '7', '8': '8', '9': '9', T: '10',
  J: 'Jack', Q: 'Queen', K: 'King',
}

const SUIT: Record<string, string> = {
  h: 'heart', d: 'diamond', c: 'club', s: 'spade',
}

/** Returns the SVG filename stem (without .svg) for a card like 'Ah' or 'Td'. */
export function cardAssetId(card: string): string {
  const rank = card[0]!
  const suit = card[1]!
  const r = RANK[rank]
  const s = SUIT[suit]
  if (!r || !s) throw new Error(`Unknown card notation: ${card}`)
  return `${s}${r}`
}
