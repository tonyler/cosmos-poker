// Shared design tokens — Holographic Casino.
// Palette: deep-void #110a1f · holographic accents (pink/lavender/cyan/peach)
//          gold #f0c820 · emerald #38e878 · bright-white #f3f0ff
// Vibe: premium, magical, alive. Deep purple-black base with floating holo color blobs.
//       Sundae-inspired glassmorphism + warm casino gold.
export const T = {
  // Room — deep purple-black void, like SundaeSwap's #110a1f
  base:          '#0a080c',
  roomVoid:      '#050406',
  surface:       '#17141c',
  surfaceRaised: '#221d29',
  modalBg:       'rgba(5, 4, 6, 0.97)',
  glass:         'rgba(16, 14, 19, 0.72)',
  cardBg:        'rgba(23, 20, 28, 0.65)',
  cardBgMuted:   'rgba(23, 20, 28, 0.40)',
  rowBg:         'rgba(255, 240, 200, 0.05)',
  pillBg:        'rgba(5, 4, 6, 0.90)',
  inputBg:       'rgba(5, 4, 6, 0.65)',

  // Poker table — vivid emerald felt pops against the indigo room
  feltLight:     '#1a5030',
  feltMid:       '#0e3020',
  feltEdge:      '#071510',
  railOuter:     'linear-gradient(180deg, #3a2810 0%, #221808 58%, #100c04 100%)',
  railHighlight: 'rgba(255, 240, 200, 0.12)',
  feltLine:      'rgba(240, 200, 32, 0.24)',

  // Borders — holo-tinted, gold for emphasis
  border:        'rgba(200, 180, 255, 0.14)',
  borderStrong:  'rgba(240, 200, 32, 0.55)',
  borderBrass:   'rgba(240, 180, 48, 0.36)',
  borderAmber:   'rgba(255, 112, 48, 0.40)',
  borderRed:     'rgba(255, 80, 80, 0.44)',
  borderRow:     'rgba(200, 180, 255, 0.10)',
  highlightEdge: 'rgba(255, 240, 220, 0.16)',

  // Text — bright white hierarchy with holo undertones
  textPrimary:     '#f5efe4',
  textSecondary:   '#d8d0c4',
  textMuted:       '#948d9c',
  textDim:         '#57505e',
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

  // Fonts — condensed Barlow for display, Barlow for everything else (same as the lounge)
  syne: "'Barlow Condensed', 'Barlow', system-ui, sans-serif",
  sans: "'Barlow', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",

  // Shadows — softer, more atmospheric
  shadowPill:   '0 4px 24px rgba(0, 0, 0, 0.45)',
  shadowCard:   '0 8px 32px rgba(0, 0, 0, 0.40), 0 0 0 1px rgba(200, 180, 255, 0.06)',
  shadowModal:  '0 24px 64px rgba(0, 0, 0, 0.65)',
  shadowTable:  '0 24px 60px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 240, 200, 0.10)',
  shadowFelt:   'inset 0 10px 28px rgba(0, 0, 0, 0.65), inset 0 0 0 1px rgba(240, 200, 32, 0.22)',
  shadowWinner: '0 0 32px rgba(255, 112, 48, 0.60)',
  shadowTurn:   '0 0 28px rgba(240, 200, 32, 0.65)',

  // Holographic accents — SundaeSwap-inspired floating color palette
  holoPink:     '#F6A8DC',
  holoLavender: '#CDB8FA',
  holoBlue:     '#6E9CFF',
  holoCyan:     '#8FE7F2',
  holoPeach:    '#FAD3C8',
} as const
