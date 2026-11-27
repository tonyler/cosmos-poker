// Shared design tokens — Midnight Indigo & Gold Poker Room.
export const T = {
  // Room & elevated surfaces
  base:          '#0a0b1a',
  roomVoid:      '#060712',
  surface:       '#111226',
  surfaceRaised: '#191b35',
  modalBg:       'rgba(6, 7, 18, 0.96)',
  glass:         'rgba(10, 11, 26, 0.88)',
  cardBg:        'rgba(17, 18, 38, 0.88)',
  cardBgMuted:   'rgba(17, 18, 38, 0.50)',
  rowBg:         'rgba(255, 255, 255, 0.045)',
  pillBg:        'rgba(6, 7, 18, 0.92)',
  inputBg:       'rgba(5, 6, 15, 0.72)',

  // Sculpted 2.5D velvet blue poker table felt & dark walnut leather rail
  feltLight:     '#1e316b',
  feltMid:       '#111b46',
  feltEdge:      '#080f28',
  railOuter:     'linear-gradient(180deg, #36291e 0%, #1f1711 58%, #110c09 100%)',
  railHighlight: 'rgba(255, 245, 224, 0.12)',
  feltLine:      'rgba(167, 139, 250, 0.20)',

  // Borders
  border:        'rgba(255, 255, 255, 0.10)',
  borderStrong:  'rgba(167, 139, 250, 0.48)',
  borderBrass:   'rgba(229, 185, 76, 0.40)',
  borderAmber:   'rgba(229, 185, 76, 0.40)',
  borderRed:     'rgba(224, 102, 97, 0.40)',
  borderRow:     'rgba(255, 255, 255, 0.08)',
  highlightEdge: 'rgba(255, 255, 255, 0.12)',

  // Text
  textPrimary:     '#ffffff',
  textSecondary:   '#c8cce8',
  textMuted:       '#8089a8',
  textDim:         '#525a7a',
  textPurple:      '#a78bfa',
  textAmber:       '#e5b94c',
  textAmberBright: '#f5d276',
  textGreen:       '#6ee7b7',
  textRed:         '#f08a86',

  // Semantic accent tints
  bgAmber:   'rgba(229, 185, 76, 0.14)',
  bgPurple:  'rgba(167, 139, 250, 0.16)',
  bgGreen:   'rgba(110, 231, 183, 0.14)',
  bgRed:     'rgba(185, 56, 52, 0.18)',
  bgMuted:   'rgba(255, 255, 255, 0.08)',

  // Seat states
  seatBg:         'rgba(6, 7, 20, 0.88)',
  seatMeBg:       'rgba(14, 16, 44, 0.94)',
  seatActingBg:   'rgba(20, 24, 65, 0.96)',
  seatWinnerBg:   'rgba(54, 40, 12, 0.95)',

  // Action & brand solids + tactile 3D bottom edges
  purple:       '#a78bfa',
  purpleEdge:   '#7c5fd4',
  green:        '#1a6642',
  greenEdge:    '#0f422a',
  red:          '#a82f2b',
  redEdge:      '#731d1a',
  amber:        '#dca732',
  amberEdge:    '#9c7116',
  amberText:    '#141005',

  // Role pucks
  btnBg:     'radial-gradient(circle at 35% 30%, #fffbeb 0%, #f5d276 54%, #c9921c 100%)',
  btnText:   '#1e1402',
  sbBg:      '#2b5f8a',
  sbBorder:  '#8ec2eb',
  sbText:    '#eff6ff',
  bbBg:      '#b8322d',
  bbBorder:  '#f59d99',
  bbText:    '#fff7ed',

  // Fonts (Epilogue + JetBrains Mono — matching gaming typography system)
  syne: "'Epilogue', system-ui, sans-serif",
  sans: "'Epilogue', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",

  // Shadows
  shadowPill:   '0 4px 16px rgba(0, 0, 0, 0.52)',
  shadowCard:   '0 8px 24px rgba(0, 0, 0, 0.44)',
  shadowModal:  '0 12px 36px rgba(0, 0, 0, 0.68)',
  shadowTable:  '0 20px 50px rgba(0, 0, 0, 0.80), inset 0 1px 0 rgba(255, 245, 224, 0.14)',
  shadowFelt:   'inset 0 10px 28px rgba(0, 0, 0, 0.68), inset 0 0 0 1px rgba(167, 139, 250, 0.28)',
  shadowWinner: '0 0 24px rgba(229, 185, 76, 0.40)',
  shadowTurn:   '0 0 20px rgba(167, 139, 250, 0.34)',
} as const
