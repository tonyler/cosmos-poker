// Chess pieces drawn in code: polished gold against black obsidian with a ruby edge.
import { useId } from 'react'
import type { ChessColor, ChessPieceType } from '../../types/chess.js'

const BASE = 'M29 75 H71 L74 82 H26 Z M24 83 H76 Q80 85 79 90 Q79 93 75 93 H25 Q21 93 21 90 Q20 85 24 83 Z'

const BODY: Record<ChessPieceType, string> = {
  pawn: 'M50 17 A13.5 13.5 0 1 1 49.9 17 Z M36 43 H64 Q67 47 62 49 H38 Q33 47 36 43 Z M42 50 Q42 63 31 74 H69 Q58 63 58 50 Z',
  rook: 'M27 17 H37 V25 H45 V17 H55 V25 H63 V17 H73 V35 L65 41 H35 L27 35 Z M36 43 H64 L65 64 L70 74 H30 L35 64 Z',
  knight: 'M33 74 C33 61 40 56 48 49 C43 49 39 50 35 54 C30 59 20 56 21 49 C22 45 26 41 30 35 C33 28 37 23 44 20 L45 8 L54 17 C70 20 78 36 76 52 C75 63 71 67 69 74 Z',
  bishop: 'M50 7 A5.5 5.5 0 1 1 49.9 7 Z M50 18 C62 26 68 36 65 44 C63 50 58 53 50 53 C42 53 37 50 35 44 C32 36 38 26 50 18 Z M36 55 H64 Q67 59 62 61 H38 Q33 59 36 55 Z M43 62 Q42 68 32 74 H68 Q58 68 57 62 Z',
  queen: 'M24 30 L36 46 L38 20 L46 44 L50 16 L54 44 L62 20 L64 46 L76 30 L68 58 H32 Z M24 21 a5 5 0 1 1 -0.1 0 Z M38 11 a5 5 0 1 1 -0.1 0 Z M50 7 a5 5 0 1 1 -0.1 0 Z M62 11 a5 5 0 1 1 -0.1 0 Z M76 21 a5 5 0 1 1 -0.1 0 Z M33 59 H67 L65 65 H35 Z M37 66 H63 L69 74 H31 Z',
  king: 'M46 5 H54 V11 H61 V18 H54 V26 H46 V18 H39 V11 H46 Z M50 27 C56 27 59 33 58 37 C64 30 78 31 78 42 C78 50 69 55 66 62 H34 C31 55 22 50 22 42 C22 31 36 30 42 37 C41 33 44 27 50 27 Z M34 63 H66 L65 68 H35 Z M37 69 H63 L67 74 H33 Z',
}

/** The cuts and eyes that turn a silhouette into its piece. */
const DETAIL: Partial<Record<ChessPieceType, string>> = {
  knight: 'M40 30 a3 3 0 1 0 0.1 0 Z M57 25 C68 33 70 49 64 63 M27 48 l4 -2',
  bishop: 'M57 28 L45 41',
  rook: 'M36 48 H64',
}

const METAL: Record<ChessColor, { stops: [number, string][]; edge: string; detail: string }> = {
  white: {
    stops: [[0, '#a5700f'], [0.28, '#fff6cc'], [0.48, '#f6c552'], [0.76, '#c38a1c'], [1, '#7a4d07']],
    edge: '#2c1a00',
    detail: '#4a2e00',
  },
  black: {
    stops: [[0, '#0b090e'], [0.28, '#77707f'], [0.46, '#2a2530'], [0.8, '#0e0c11'], [1, '#050406']],
    edge: '#ff4d6a',
    detail: '#ff8597',
  },
}

export function Piece({ type, color }: { type: ChessPieceType; color: ChessColor }) {
  const id = `metal-${useId().replace(/:/g, '')}`
  const { stops, edge, detail } = METAL[color]
  return (
    <svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden style={{ display: 'block', pointerEvents: 'none' }}>
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="20" y1="20" x2="80" y2="44">
          {stops.map(([at, tone]) => <stop key={at} offset={at} stopColor={tone} />)}
        </linearGradient>
      </defs>
      <path d={`${BODY[type]} ${BASE}`} fill={`url(#${id})`} stroke={edge} strokeWidth="2.4" strokeLinejoin="round" />
      {DETAIL[type] && <path d={DETAIL[type]} fill="none" stroke={detail} strokeWidth="2.8" strokeLinecap="round" />}
    </svg>
  )
}
