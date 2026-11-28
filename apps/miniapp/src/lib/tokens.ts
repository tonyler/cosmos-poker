// Shared design tokens — Neon Casino.
// Palette: electric-indigo #1a1438 · bright-gold #f0c820 · vivid-coral #ff7030
//          lime-emerald #38e878 · bright-white #f8f4ff
// Vibe: fun, alive, addictive. Rich purple base has COLOR in it — not a void.
//       Gold = money flash. Coral = excitement. Green = winning.
export const T = {
  // Room — rich indigo-purple, like a neon-lit casino floor
  base:          '#1a1438',
  roomVoid:      '#100d28',
  surface:       '#251d4c',
  surfaceRaised: '#32285e',
  modalBg:       'rgba(10, 8, 24, 0.97)',
  glass:         'rgba(16, 12, 36, 0.92)',
  cardBg:        'rgba(22, 18, 48, 0.95)',
  cardBgMuted:   'rgba(22, 18, 48, 0.55)',
  rowBg:         'rgba(255, 240, 160, 0.05)',
  pillBg:        'rgba(10, 8, 24, 0.95)',
  inputBg:       'rgba(10, 8, 24, 0.78)',

  // Poker table — vivid emerald felt pops against the indigo room
  feltLight:     '#1a5030',
  feltMid:       '#0e3020',
  feltEdge:      '#071510',
  railOuter:     'linear-gradient(180deg, #3a2810 0%, #221808 58%, #100c04 100%)',
  railHighlight: 'rgba(255, 240, 200, 0.12)',
  feltLine:      'rgba(240, 200, 32, 0.24)',

  // Borders — purple-tinted, gold for emphasis
  border:        'rgba(180, 160, 255, 0.14)',
  borderStrong:  'rgba(240, 200, 32, 0.60)',
  borderBrass:   'rgba(240, 180, 48, 0.46)',
  borderAmber:   'rgba(255, 112, 48, 0.46)',
  borderRed:     'rgba(255, 80, 80, 0.44)',
  borderRow:     'rgba(180, 160, 255, 0.09)',
  highlightEdge: 'rgba(255, 240, 220, 0.18)',

  // Text — bright white hierarchy, legible and vibrant
  textPrimary:     '#f8f4ff',
  textSecondary:   '#c8b8f0',
  textMuted:       '#8870b8',
  textDim:         '#4a3878',
  textGold:        '#f0c820', // active states, gold accents
  textPurple:      '#f0c820', // ponytail: alias kept for existing call sites — same value
  textAmber:       '#ff8040',
  textAmberBright: '#ffaa60',
  textGreen:       '#38e878',
  textRed:         '#ff5858',

  // Semantic tints
  bgAmber:   'rgba(255, 112, 48, 0.16)',
  bgPurple:  'rgba(240, 200, 32, 0.14)',
  bgGreen:   'rgba(56, 232, 120, 0.13)',
  bgRed:     'rgba(255, 80, 80, 0.18)',
  bgMuted:   'rgba(180, 160, 255, 0.08)',

  // Seat states
  seatBg:         'rgba(10, 8, 24, 0.90)',
  seatMeBg:       'rgba(16, 12, 36, 0.95)',
  seatActingBg:   'rgba(24, 18, 50, 0.97)',
  seatWinnerBg:   'rgba(60, 48, 8, 0.96)',

  // Action solids
  purple:       '#c89010',
  purpleEdge:   '#7a5608',
  green:        '#1a9050',
  greenEdge:    '#0e5830',
  red:          '#d43838',
  redEdge:      '#8a2020',
  amber:        '#e06820',
  amberEdge:    '#904008',
  amberText:    '#1a0800',

  // Role pucks
  btnBg:     'radial-gradient(circle at 35% 30%, #fffbeb 0%, #f5d276 54%, #c9921c 100%)',
  btnText:   '#1e1402',
  sbBg:      '#1a3060',
  sbBorder:  '#60a8e8',
  sbText:    '#deeeff',
  bbBg:      '#601818',
  bbBorder:  '#e06060',
  bbText:    '#fff0ee',

  // Fonts
  syne: "'Epilogue', system-ui, sans-serif",
  sans: "'Epilogue', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",

  // Shadows
  shadowPill:   '0 4px 20px rgba(0, 0, 0, 0.55)',
  shadowCard:   '0 8px 28px rgba(0, 0, 0, 0.50)',
  shadowModal:  '0 16px 48px rgba(0, 0, 0, 0.75)',
  shadowTable:  '0 24px 60px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 240, 200, 0.10)',
  shadowFelt:   'inset 0 10px 28px rgba(0, 0, 0, 0.65), inset 0 0 0 1px rgba(240, 200, 32, 0.22)',
  shadowWinner: '0 0 32px rgba(255, 112, 48, 0.60)',
  shadowTurn:   '0 0 28px rgba(240, 200, 32, 0.65)',
} as const
