// Shared design tokens — Forest Green & Cream Poker Room.
// Palette: hunter-green #386641 · sage-green #6a994e · yellow-green #a7c957
//          vanilla-cream #f2e8cf · blushed-brick #bc4749
export const T = {
  // Room & elevated surfaces
  base:          '#1a2d1c',
  roomVoid:      '#0e1a0f',
  surface:       '#243d26',
  surfaceRaised: '#2e5033',
  modalBg:       'rgba(10, 18, 11, 0.96)',
  glass:         'rgba(16, 28, 17, 0.88)',
  cardBg:        'rgba(26, 45, 28, 0.90)',
  cardBgMuted:   'rgba(26, 45, 28, 0.50)',
  rowBg:         'rgba(255, 255, 255, 0.045)',
  pillBg:        'rgba(10, 18, 11, 0.92)',
  inputBg:       'rgba(10, 18, 11, 0.72)',

  // Sculpted 2.5D velvet green poker table felt & dark walnut leather rail
  feltLight:     '#1e4524',
  feltMid:       '#143319',
  feltEdge:      '#091a0a',
  railOuter:     'linear-gradient(180deg, #36291e 0%, #1f1711 58%, #110c09 100%)',
  railHighlight: 'rgba(255, 245, 224, 0.12)',
  feltLine:      'rgba(167, 201, 87, 0.20)',

  // Borders
  border:        'rgba(255, 255, 255, 0.10)',
  borderStrong:  'rgba(167, 201, 87, 0.50)',
  borderBrass:   'rgba(229, 185, 76, 0.40)',
  borderAmber:   'rgba(229, 185, 76, 0.40)',
  borderRed:     'rgba(188, 71, 73, 0.44)',
  borderRow:     'rgba(255, 255, 255, 0.08)',
  highlightEdge: 'rgba(255, 255, 255, 0.14)',

  // Text
  textPrimary:     '#f2e8cf',
  textSecondary:   '#c0d49a',
  textMuted:       '#8aaa70',
  textDim:         '#4a6a39',
  textPurple:      '#a7c957',
  textAmber:       '#e5b94c',
  textAmberBright: '#f5d276',
  textGreen:       '#a7c957',
  textRed:         '#e07878',

  // Semantic accent tints
  bgAmber:   'rgba(229, 185, 76, 0.14)',
  bgPurple:  'rgba(167, 201, 87, 0.16)',
  bgGreen:   'rgba(167, 201, 87, 0.14)',
  bgRed:     'rgba(188, 71, 73, 0.20)',
  bgMuted:   'rgba(255, 255, 255, 0.08)',

  // Seat states
  seatBg:         'rgba(10, 20, 11, 0.88)',
  seatMeBg:       'rgba(16, 32, 18, 0.94)',
  seatActingBg:   'rgba(22, 44, 24, 0.96)',
  seatWinnerBg:   'rgba(54, 40, 12, 0.95)',

  // Action & brand solids + tactile 3D bottom edges
  purple:       '#a7c957',
  purpleEdge:   '#7a9636',
  green:        '#386641',
  greenEdge:    '#254530',
  red:          '#bc4749',
  redEdge:      '#8c3133',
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

  // Fonts
  syne: "'Epilogue', system-ui, sans-serif",
  sans: "'Epilogue', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",

  // Shadows
  shadowPill:   '0 4px 16px rgba(0, 0, 0, 0.52)',
  shadowCard:   '0 8px 24px rgba(0, 0, 0, 0.44)',
  shadowModal:  '0 12px 36px rgba(0, 0, 0, 0.68)',
  shadowTable:  '0 20px 50px rgba(0, 0, 0, 0.80), inset 0 1px 0 rgba(255, 245, 224, 0.14)',
  shadowFelt:   'inset 0 10px 28px rgba(0, 0, 0, 0.68), inset 0 0 0 1px rgba(167, 201, 87, 0.28)',
  shadowWinner: '0 0 24px rgba(229, 185, 76, 0.40)',
  shadowTurn:   '0 0 20px rgba(167, 201, 87, 0.34)',
} as const
