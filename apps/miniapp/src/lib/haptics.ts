// ponytail: no-ops; haptics were Telegram WebView only
export const haptic = {
  impact: (_style?: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => {},
  notify: (_type: 'success' | 'warning' | 'error') => {},
}
