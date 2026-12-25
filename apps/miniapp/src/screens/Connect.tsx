import { useState, useEffect } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { keplr, signInWithKeplr } from '../lib/keplr.js'
import { Hero, Row, Tile } from '../lounge/ui.js'

/** The web app's front door: sign in with Keplr. */
export function Connect({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const showToast = useStore((s) => s.showToast)
  const setScreen = useStore((s) => s.setScreen)
  const showMoneyInfo = useStore((s) => s.showDisclaimer)
  const [busy, setBusy] = useState(false)
  const [installed, setInstalled] = useState(Boolean(keplr()))
  useEffect(() => {
    if (!installed) {
      const id = setTimeout(() => setInstalled(Boolean(keplr())), 500)
      return () => clearTimeout(id)
    }
  }, [])

  const connect = async () => {
    if (!keplr()) { setInstalled(false); return }
    setBusy(true)
    try {
      onSignedIn(await signInWithKeplr(await api.config()))
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Couldn't connect")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="lg-page">
      <div className="lg-scroll">
        <Hero title="Pull up a chair." />
        <div className="lg-col">
          <main className="lg-panel">
            <div className="lg-connect-brand">
              <img src="logo.png" alt="" />
              <strong>MEOW</strong>
            </div>

            {installed
              ? <Row tone="main" lead={<Tile icon="wallet" />} title={busy ? 'Connecting…' : 'Connect Keplr'} disabled={busy} onClick={connect} />
              : <Row tone="main" lead={<Tile icon="wallet" />} title="Get Keplr wallet" onClick={() => window.open('https://www.keplr.app/get', '_blank', 'noopener')} />}
          </main>
          <nav className="lg-panel" aria-label="Menu">
            <Row lead={<Tile icon="eye" color="mint" />} title="Look around" onClick={() => setScreen('lobby')} />
            <Row lead={<Tile icon="help" />} title="How money works" onClick={showMoneyInfo} />
          </nav>
        </div>
      </div>
    </div>
  )
}
