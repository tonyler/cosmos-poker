import { useState, useEffect } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { keplr, signInWithKeplr } from '../lib/keplr.js'
import { Button } from '../components/ui/kit.js'
import { T } from '../lib/tokens.js'

/** Decorative floating card pair — atmospheric, not interactive. */
function FloatingCards() {
  return (
    <div aria-hidden style={{ position: 'relative', width: 110, height: 80, flexShrink: 0 }}>
      {/* Back card: Ace of Spades, tilted left */}
      <div style={{
        position: 'absolute',
        left: 0, top: 8,
        width: 54, height: 76,
        borderRadius: 7,
        background: 'linear-gradient(165deg, #ffffff 0%, #f0f0f8 100%)',
        boxShadow: '0 6px 24px rgba(0,0,0,0.70), inset 0 0 0 1px rgba(0,0,0,0.08)',
        transform: 'rotate(-10deg)',
        display: 'flex', flexDirection: 'column',
        padding: '5px 6px',
        gap: 2,
      }}>
        <span style={{ fontFamily: 'ui-rounded, system-ui', fontWeight: 800, fontSize: 15, lineHeight: 1, color: '#111827', letterSpacing: '-0.03em' }}>A</span>
        <svg width="11" height="11" viewBox="0 0 24 24"><path fill="#111827" d="M12 1.8c-3.4 3.9-9.4 7.4-9.4 11.9 0 2.8 2.2 4.9 4.9 4.9 1.5 0 2.8-.6 3.6-1.6-.3 2-1.1 3.6-2.6 4.9h7c-1.5-1.3-2.3-2.9-2.6-4.9.8 1 2.1 1.6 3.6 1.6 2.7 0 4.9-2.1 4.9-4.9 0-4.5-6-8-9.4-11.9z"/></svg>
      </div>
      {/* Front card: King of Hearts, tilted right */}
      <div style={{
        position: 'absolute',
        right: 0, top: 0,
        width: 54, height: 76,
        borderRadius: 7,
        background: 'linear-gradient(165deg, #ffffff 0%, #f7f0fa 100%)',
        boxShadow: '0 8px 28px rgba(0,0,0,0.75), inset 0 0 0 1px rgba(0,0,0,0.07)',
        transform: 'rotate(8deg)',
        display: 'flex', flexDirection: 'column',
        padding: '5px 6px',
        gap: 2,
      }}>
        <span style={{ fontFamily: 'ui-rounded, system-ui', fontWeight: 800, fontSize: 15, lineHeight: 1, color: '#e11d48', letterSpacing: '-0.03em' }}>K</span>
        <svg width="11" height="11" viewBox="0 0 24 24"><path fill="#e11d48" d="M12 21.3s-8.4-5.1-10.2-10.3C.6 7.4 2.9 3.6 6.8 3.6c2.2 0 3.9 1.3 5.2 3.2 1.3-1.9 3-3.2 5.2-3.2 3.9 0 6.2 3.8 5 7.4C20.4 16.2 12 21.3 12 21.3z"/></svg>
      </div>
    </div>
  )
}

/** The web app's front door: sign in with Keplr. */
export function Connect({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const showToast = useStore((s) => s.showToast)
  const [busy, setBusy] = useState(false)
  const [showKeplrInfo, setShowKeplrInfo] = useState(false)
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
      padding: '24px 24px 40px',
      position: 'relative',
      overflow: 'hidden',
      // Casino floor: deep indigo base, gold halo at top, faint card-suit watermark
      background: [
        `radial-gradient(ellipse 100% 55% at 50% -5%, rgba(240, 200, 32, 0.18) 0%, transparent 60%)`,
        `radial-gradient(ellipse 60% 40% at 10% 90%, rgba(140, 100, 255, 0.14) 0%, transparent 55%)`,
        `radial-gradient(ellipse 60% 40% at 90% 80%, rgba(255, 112, 48, 0.09) 0%, transparent 55%)`,
        `linear-gradient(180deg, ${T.base} 0%, ${T.roomVoid} 100%)`,
      ].join(', '),
    }}>

      {/* Faint suit watermarks for atmosphere */}
      <div aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
        <span style={{ position: 'absolute', top: '8%', left: '6%', fontSize: 96, opacity: 0.04, color: '#fff', lineHeight: 1 }}>♠</span>
        <span style={{ position: 'absolute', bottom: '10%', right: '8%', fontSize: 112, opacity: 0.04, color: '#e11d48', lineHeight: 1 }}>♥</span>
        <span style={{ position: 'absolute', top: '42%', right: '4%', fontSize: 72, opacity: 0.03, color: '#fff', lineHeight: 1 }}>♦</span>
        <span style={{ position: 'absolute', bottom: '28%', left: '5%', fontSize: 64, opacity: 0.03, color: '#fff', lineHeight: 1 }}>♣</span>
      </div>

      <div className="connect-panel" style={{
        position: 'relative',
        zIndex: 1,
        background: 'rgba(16, 12, 36, 0.92)',
        border: `1px solid rgba(240, 200, 32, 0.28)`,
        borderRadius: 24,
        boxShadow: '0 2px 0 rgba(240,200,32,0.18), 0 24px 64px rgba(0,0,0,0.80)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 20,
        padding: '32px 28px 28px',
        width: '100%',
        maxWidth: 320,
      }}>
        {/* Decorative cards + logo row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <FloatingCards />
          <img src="logo.png" alt="" style={{ width: 56, height: 56, borderRadius: 14, flexShrink: 0, boxShadow: '0 4px 16px rgba(0,0,0,0.60)' }} />
        </div>

        {/* Headline */}
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontFamily: T.syne, fontSize: 26, fontWeight: 800, color: T.textPrimary, letterSpacing: '-0.02em', lineHeight: 1.1 }}>
            ATOM POKER
          </div>
          <div style={{ marginTop: 7, fontFamily: T.sans, fontSize: 13, fontWeight: 500, color: T.textSecondary, lineHeight: 1.4 }}>
            Texas Hold'em for real ATOM, on-chain.
          </div>
          <div style={{ marginTop: 3, fontFamily: T.sans, fontSize: 12, color: T.textMuted }}>
            Sit &amp; Go tournaments · instant withdrawals
          </div>
        </div>

        {/* Divider */}
        <div style={{ width: '100%', height: 1, background: `linear-gradient(90deg, transparent, rgba(240,200,32,0.22), transparent)` }} />

        {/* CTA */}
        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {installed
            ? <Button disabled={busy} onClick={connect}>{busy ? 'Connecting…' : 'Connect Keplr'}</Button>
            : <Button onClick={() => window.open('https://www.keplr.app/get', '_blank', 'noopener')}>Get Keplr wallet →</Button>}

          <button
            type="button"
            onClick={() => setShowKeplrInfo(v => !v)}
            style={{
              background: 'none', border: 'none',
              color: T.textMuted, fontFamily: T.sans, fontSize: 12,
              cursor: 'pointer', padding: '4px 0',
              textDecoration: 'underline', textUnderlineOffset: 3,
            }}
          >
            {showKeplrInfo ? 'Hide' : 'What is Keplr?'}
          </button>

          {showKeplrInfo && (
            <div style={{
              background: T.rowBg,
              border: `1px solid ${T.borderRow}`,
              borderRadius: 10,
              padding: '10px 12px',
              fontFamily: T.sans,
              fontSize: 12,
              color: T.textSecondary,
              lineHeight: 1.5,
            }}>
              Keplr is a browser wallet for the Cosmos ecosystem. It holds your ATOM and signs transactions — your keys, your funds. Install it free from keplr.app, then return here.
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
