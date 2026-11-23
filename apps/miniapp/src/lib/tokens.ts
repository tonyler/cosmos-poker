// Shared design tokens — all UI should reference these instead of raw values
export const T = {
  // Backgrounds
  base:        '#0d0b1e',
  modalBg:     'rgba(13,10,32,0.97)',
  cardBg:      'rgba(26,16,96,0.45)',
  cardBgMuted: 'rgba(26,16,96,0.25)',
  rowBg:       'rgba(255,255,255,0.04)',
  pillBg:      'rgba(10,9,25,0.93)',
  inputBg:     'rgba(255,255,255,0.05)',

  // Borders
  border:       'rgba(167,139,250,0.2)',   // standard card / modal / inputs
  borderStrong: 'rgba(167,139,250,0.4)',
  borderAmber:  'rgba(245,158,11,0.35)',
  borderRed:    'rgba(220,38,38,0.3)',
  borderRow:    'rgba(255,255,255,0.07)',

  // Text
  textPrimary:      '#ffffff',
  textSecondary:    '#e2e8f0',
  textMuted:        '#9ca3af',
  textDim:          '#6b7280',
  textPurple:       '#a78bfa',
  textAmber:        '#f59e0b',
  textAmberBright:  '#fcd34d',
  textGreen:        '#34d399',
  textRed:          '#f87171',

  // Semantic accent backgrounds
  bgAmber:  'rgba(245,158,11,0.12)',
  bgPurple: 'rgba(124,58,237,0.15)',
  bgRed:    'rgba(220,38,38,0.12)',

  // Brand solids
  purple: '#7c3aed',
  green:  '#059669',
  red:    '#dc2626',
  amber:  '#f59e0b',

  // The table
  felt: 'radial-gradient(ellipse at 50% 45%, #1a1060 0%, #0d0b1e 70%)',
  sheetBg: 'rgba(22,14,78,0.97)',

  // Fonts
  /** Headings and the wordmark only. */
  display: 'Syne, system-ui, sans-serif',
  /** Everything else: the platform's own UI font. */
  ui: 'system-ui, -apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
  /** Numbers: amounts, stacks, timers. */
  mono: '"DM Mono", ui-monospace, monospace',

  // Shadows
  shadowPill:  '0 2px 12px rgba(0,0,0,0.5)',
  shadowModal: '0 8px 32px rgba(0,0,0,0.6)',
} as const
