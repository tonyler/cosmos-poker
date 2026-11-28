import { useState, useEffect } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { keplr, signInWithKeplr } from '../lib/keplr.js'
import { Button } from '../components/ui/kit.js'
import { T } from '../lib/tokens.js'

/** The web app's front door (outside Telegram): sign in with Keplr. */
export function Connect({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const showToast = useStore((s) => s.showToast)
  const [busy, setBusy] = useState(false)
  // window.keplr is injected asynchronously — one deferred check is enough.
  const [installed, setInstalled] = useState(Boolean(keplr()))
  useEffect(() => {
    if (!installed) {
      const id = setTimeout(() => setInstalled(Boolean(keplr())), 500)
      return () => clearTimeout(id)
    }
  }, [])

  const connect = async () => {
    if (!keplr()) { setInstalled(false); return } // re-check at click time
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
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 24,
      padding: 24,
      background: `radial-gradient(ellipse 85% 50% at 50% 34%, rgba(140, 100, 255, 0.22) 0%, ${T.base} 66%)`,
    }}>
      <div className="connect-panel" style={{
        background: T.cardBg,
        border: `1px solid ${T.border}`,
        borderRadius: 20,
        boxShadow: T.shadowCard,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 16,
        padding: '28px 24px',
        width: '100%',
        maxWidth: 320,
      }}>
        <img src="logo.png" alt="ATOM Poker" style={{ width: 96, height: 96, borderRadius: 20 }} />

        <div style={{ fontFamily: T.syne, fontSize: 28, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em', textAlign: 'center' }}>
          ATOM POKER
        </div>

        <div style={{ width: '100%' }}>
          {installed
            ? <Button disabled={busy} onClick={connect}>{busy ? 'Connecting…' : 'Connect Keplr'}</Button>
            : <Button onClick={() => window.open('https://www.keplr.app/get', '_blank', 'noopener')}>Get Keplr</Button>}
        </div>
      </div>
    </div>
  )
}
