/** The moves of a PGN record, without headers, numbers, comments or the result. */
export function pgnMoves(pgn: string): string[] {
  return pgn
    .replace(/^\[.*\]$/gm, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\d+\.+/g, ' ')
    .split(/\s+/)
    .filter((token) => token && !['1-0', '0-1', '1/2-1/2', '*'].includes(token))
}
