import { Component, type ReactNode } from 'react'
import { Button } from './kit.js'
import { T } from '../../lib/tokens.js'

/** A crash shows one way out instead of a blank screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error('[miniapp] crashed', error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <Message text="Something went wrong" action="Reload" onAction={() => window.location.reload()} />
  }
}

/** A full-screen message, with an optional action. */
export function Message({ text, action, onAction, tone = 'muted' }: { text: string; action?: string; onAction?: () => void; tone?: 'muted' | 'error' }) {
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 20, padding: 24, background: T.base }}>
      <div style={{ fontFamily: T.ui, fontSize: 15, fontWeight: 700, color: tone === 'error' ? T.textRed : T.textMuted, textAlign: 'center' }}>{text}</div>
      {action && <div style={{ display: 'flex', width: '100%', maxWidth: 240 }}><Button variant="secondary" onClick={onAction}>{action}</Button></div>}
    </div>
  )
}
