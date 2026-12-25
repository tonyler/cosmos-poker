import { Component, type ReactNode } from 'react'
import { useStore } from '../store/index.js'
import { Row, Tile } from './ui.js'

// A deploy renames the lazy files, so a tab opened before it asks for ones that are gone.
const STALE_CHUNK = /dynamically imported module|module script failed|preload CSS/i
const RELOADED = 'meow:reloaded'

/** Stands in for a screen whose code is still on its way. */
export function ScreenLoading() {
  return (
    <div className="lg lg-splash" role="status">
      <span className="lg-spinner" aria-hidden />
      <span className="lg-sr">Loading…</span>
    </div>
  )
}

/** A screen that fails to load or draw leaves a way out, never an empty page. */
export class ScreenBoundary extends Component<{ children: ReactNode; reload?: () => void }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    // Offline, a reload would only trade the app for the browser's error page.
    if (!STALE_CHUNK.test(error.message) || navigator.onLine === false) return
    // One reload fetches the new files. At most one a minute, so it never loops.
    try {
      if (Date.now() - Number(sessionStorage.getItem(RELOADED)) < 60_000) return
      sessionStorage.setItem(RELOADED, String(Date.now()))
    } catch {
      return // No storage, no guard: the player reloads by hand.
    }
    this.reload()
  }

  reload = () => (this.props.reload ?? (() => window.location.reload()))()

  render() {
    if (!this.state.failed) return this.props.children
    const { screen, setScreen } = useStore.getState()
    return (
      <div className="lg lg-splash">
        <div className="lg-panel lg-retry">
          <Row tone="main" lead={<Tile icon="refresh" color="coral" />} title={<span role="alert">Couldn't load</span>} end="Retry" onClick={this.reload} />
          {screen !== 'lobby' && <Row lead={<Tile icon="back" />} title="Lobby" onClick={() => setScreen('lobby')} />}
        </div>
      </div>
    )
  }
}
