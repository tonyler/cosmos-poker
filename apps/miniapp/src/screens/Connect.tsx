import { useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { keplr, signInWithKeplr } from '../lib/keplr.js'
import { Button } from '../components/ui/kit.js'
import { T } from '../lib/tokens.js'

/** The web app's front door (outside Telegram): sign in with Keplr. */
export function Connect({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const showToast = useStore((s) => s.showToast)
  const [busy, setBusy] = useState(false)
  const installed = Boolean(keplr())

  const connect = async () => {
    setBusy(true)
    try {
      onSignedIn(await signInWithKeplr(await api.config()))
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : 'Couldn’t connect')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 28, padding: 24, background: T.base }}>
      <div style={{ fontFamily: T.display, fontSize: 28, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em' }}>ATOM POKER</div>
      <div style={{ width: '100%', maxWidth: 320, display: 'flex' }}>
        {installed
          ? <Button disabled={busy} onClick={connect}>{busy ? 'Connecting…' : 'Connect Keplr'}</Button>
          : <Button onClick={() => window.open('https://www.keplr.app/get', '_blank', 'noopener')}>Get Keplr</Button>}
      </div>
    </div>
  )
}
