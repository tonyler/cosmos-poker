// Shared design tokens — Midnight Felt (see DESIGN.md). No raw colours in components.
export const T = {
  // Room & elevated surfaces
  base:          '#0d0b1e',
  roomVoid:      '#080714',
  surface:       'rgba(17, 15, 36, 0.88)',
  surfaceRaised: 'rgba(26, 22, 54, 0.94)',
  modalBg:       'rgba(11, 10, 26, 0.96)',
  glass:         'rgba(13, 11, 30, 0.84)',
  cardBg:        'rgba(19, 17, 42, 0.82)',
  cardBgMuted:   'rgba(19, 17, 42, 0.45)',
  rowBg:         'rgba(255, 255, 255, 0.04)',
  pillBg:        'rgba(10, 9, 25, 0.93)',
  inputBg:       'rgba(255, 255, 255, 0.055)',

  // Sculpted 2.5D emerald table felt & rail
  feltLight:     '#16614d',
  feltMid:       '#0b352c',
  feltEdge:      '#051a1b',
  railOuter:     'linear-gradient(180deg, #272347 0%, #141129 58%, #0b091a 100%)',
  railHighlight: 'rgba(255, 255, 255, 0.11)',
  feltLine:      'rgba(252, 211, 77, 0.12)',

  // Borders
  border:        'rgba(255, 255, 255, 0.10)',
  borderStrong:  'rgba(167, 139, 250, 0.55)',
  borderBrass:   'rgba(245, 158, 11, 0.36)',
  borderAmber:   'rgba(245, 158, 11, 0.36)',
  borderRed:     'rgba(248, 113, 113, 0.35)',
  borderRow:     'rgba(255, 255, 255, 0.08)',
  highlightEdge: 'rgba(255, 255, 255, 0.12)',

  // Text
  textPrimary:     '#f8fafc',
  textSecondary:   '#cbd5e1',
  textMuted:       '#8b95ad',
  textDim:         '#64708a',
  textPurple:      '#c4b5fd',
  textAmber:       '#f59e0b',
  textAmberBright: '#fcd34d',
  textGreen:       '#34d399',
  textRed:         '#f87171',

  // Semantic accent tints
  bgAmber:   'rgba(245, 158, 11, 0.13)',
  bgPurple:  'rgba(124, 58, 237, 0.18)',
  bgGreen:   'rgba(16, 185, 129, 0.14)',
  bgRed:     'rgba(220, 38, 38, 0.15)',
  bgMuted:   'rgba(255, 255, 255, 0.08)',

  // Seat states
  seatBg:         'rgba(13, 11, 30, 0.84)',
  seatMeBg:       'rgba(22, 17, 56, 0.90)',
  seatActingBg:   'rgba(33, 22, 82, 0.95)',
  seatWinnerBg:   'rgba(46, 30, 7, 0.94)',

  // Action & brand solids + tactile 3D bottom edges
  purple:       '#7c3aed',
  purpleEdge:   '#5b21b6',
  green:        '#059669',
  greenEdge:    '#047857',
  red:          '#dc2626',
  redEdge:      '#991b1b',
  redPrimed:    '#7f1d1d',
  redPrimedTxt: '#fca5a5',
  amber:        '#f59e0b',
  amberEdge:    '#b45309',
  amberText:    '#1c1202',

  // Role pucks
  btnBg:     'radial-gradient(circle at 35% 30%, #fffbeb 0%, #fde68a 52%, #d97706 100%)',
  btnText:   '#291800',
  sbBg:      '#2563eb',
  sbBorder:  '#93c5fd',
  sbText:    '#eff6ff',
  bbBg:      '#dc2626',
  bbBorder:  '#fca5a5',
  bbText:    '#fff7ed',

  // Fonts (self-hosted via @fontsource; Syne for display >=20px only; UI sans for controls; DM Mono for numbers)
  syne: "'Syne', system-ui, sans-serif",
  sans: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  mono: "'DM Mono', ui-monospace, SFMono-Regular, monospace",

  // Shadows
  shadowPill:   '0 4px 16px rgba(0, 0, 0, 0.52)',
  shadowCard:   '0 8px 24px rgba(0, 0, 0, 0.45)',
  shadowModal:  '0 12px 36px rgba(0, 0, 0, 0.68)',
  shadowTable:  '0 18px 46px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
  shadowFelt:   'inset 0 10px 28px rgba(0, 0, 0, 0.68), inset 0 0 0 1px rgba(245, 158, 11, 0.28)',
  shadowWinner: '0 0 24px rgba(245, 158, 11, 0.36)',
  shadowTurn:   '0 0 20px rgba(124, 58, 237, 0.36)',
} as const
