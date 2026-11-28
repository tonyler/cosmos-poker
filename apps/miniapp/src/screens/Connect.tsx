import { useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { keplr, signInWithKeplr } from '../lib/keplr.js'
import { Button } from '../components/ui/kit.js'
import { CardFace } from '../components/ui/Card.js'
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
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 24,
      padding: 24,
      background: `radial-gradient(ellipse 85% 50% at 50% 34%, rgba(80, 60, 160, 0.36) 0%, ${T.base} 66%)`,
    }}>
      <div className="connect-panel" style={{
        background: T.cardBg,
        border: `1px solid ${T.border}`,
        borderRadius: 20,
        boxShadow: T.shadowCard,
      }}>
        {/* Fanned Ace-King emblem */}
        <div aria-hidden style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 4 }}>
          <div style={{ transform: 'rotate(-9deg) translateX(8px)' }}>
            <CardFace card="As" size="md" />
          </div>
          <div style={{ transform: 'rotate(8deg) translateX(-8px) translateY(3px)' }}>
            <CardFace card="Kh" size="md" />
          </div>
        </div>

        <div style={{ fontFamily: T.syne, fontSize: 28, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em' }}>
          ATOM POKER
        </div>

        <div style={{ width: '100%', maxWidth: 300, display: 'flex' }}>
          {installed
            ? <Button disabled={busy} onClick={connect}>{busy ? 'Connecting…' : 'Connect Keplr'}</Button>
            : <Button onClick={() => window.open('https://www.keplr.app/get', '_blank', 'noopener')}>Get Keplr</Button>}
        </div>
      </div>
    </div>
  )
}
