import '@testing-library/jest-dom'
import { vi } from 'vitest'

vi.mock('@telegram-apps/sdk-react', () => ({
  SDKProvider: ({ children }: { children: React.ReactNode }) => children,
  useInitData: () => ({ user: { id: 12345, firstName: 'Dev', username: 'devuser' } }),
  useMiniApp: () => ({ ready: vi.fn(), expand: vi.fn() }),
  useThemeParams: () => ({ colorScheme: 'dark' }),
  useViewport: () => ({ height: 670, isExpanded: true }),
}))
