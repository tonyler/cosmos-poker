import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from './store/index.js'
import { api } from './lib/api.js'
import { resolveStartParam, takeLinkedGame } from './lib/startParam.js'
import { Lobby } from './screens/Lobby.js'
import { WaitingRoom } from './screens/WaitingRoom.js'
import { Toast } from './components/ui/Toast.js'
import { Connect } from './screens/Connect.js'
import { ProfileSettings } from './screens/ProfileSettings.js'
import { savedSession } from './lib/keplr.js'
// Dev fixtures loaded dynamically so they're tree-shaken from production builds.
// The promise resolves before first render because the IS_DEV useEffect awaits it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let MOCK_ME: any, MOCK_VIEW: any, MOCK_VIEW_SHOWDOWN: any
const fixturesReady = import.meta.env.DEV
  ? import('./lib/fixtures.js').then((f) => { MOCK_ME = f.MOCK_ME; MOCK_VIEW = f.MOCK_VIEW; MOCK_VIEW_SHOWDOWN = f.MOCK_VIEW_SHOWDOWN })
  : Promise.resolve()
import { pokerSound } from './lib/sound.js'
import { T } from './lib/tokens.js'

// ponytail: lazy-loaded so table components, QR code, and animations don't bloat the initial bundle
const Wallet = lazy(() => import('./screens/Wallet.js').then(m => ({ default: m.Wallet })))
const TableScreen = lazy(() => import('./screens/TableScreen.js').then(m => ({ default: m.TableScreen })))
const Result = lazy(() => import('./screens/Result.js').then(m => ({ default: m.Result })))
const HandHistory = lazy(() => import('./screens/HandHistory.js').then(m => ({ default: m.HandHistory })))
// Chess screens — deferred because three.js is heavy (~500KB)
const ChessWaiting = lazy(() => import('./screens/ChessWaiting.js').then(m => ({ default: m.ChessWaiting })))
const ChessScreen = lazy(() => import('./screens/ChessScreen.js').then(m => ({ default: m.ChessScreen })))
const ChessResult = lazy(() => import('./screens/ChessResult.js').then(m => ({ default: m.ChessResult })))

const IS_DEV = import.meta.env.DEV
const AUDIO_GESTURES = ['pointerup', 'touchend', 'click', 'keydown'] as const
const DISCLAIMER_KEY = 'meow:disclaimer-ack'

const GITHUB_URL = 'https://github.com/tonyler/cosmos-poker'
const CONTRACT_URL = 'https://www.mintscan.io/cosmos/address/cosmos13uegnca7x98ca40qqq079yaq5acraas8q95hupnnutlmxzdxae6qct8yq0'

function Disclaimer({ onAccept }: { onAccept: () => void }) {
  const linkStyle = { color: T.textAmberBright, textDecoration: 'underline', textUnderlineOffset: 3 } as const
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(0,0,0,0.85)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 20,
    }}>
      <div style={{
        background: T.glass, border: `1px solid ${T.borderBrass}`, borderRadius: 20,
        boxShadow: T.shadowModal, maxWidth: 380, width: '100%', padding: '28px 24px 24px',
        display: 'flex', flexDirection: 'column', gap: 16,
      }}>
        <div style={{ fontFamily: T.syne, fontSize: 20, fontWeight: 800, color: T.textPrimary, textAlign: 'center' }}>
          Welcome to MEOW
        </div>
        <div style={{ fontFamily: T.sans, fontSize: 13, color: T.textSecondary, lineHeight: 1.6 }}>
          MEOW is a <strong style={{ color: T.textPrimary }}>free, non-profit, fully open-source</strong> project.
          There are no fees, no commissions, and no operator revenue of any kind.
        </div>
        <div style={{ fontFamily: T.sans, fontSize: 13, color: T.textSecondary, lineHeight: 1.6 }}>
          All funds are held and settled by an{' '}
          <a href={CONTRACT_URL} target="_blank" rel="noopener noreferrer" style={linkStyle}>
            on-chain CosmWasm smart contract
          </a>{' '}
          on the Cosmos Hub. No person or entity has custody of player funds at any point.
        </div>
        <div style={{ fontFamily: T.sans, fontSize: 13, color: T.textSecondary, lineHeight: 1.6 }}>
          The entire source code is public on{' '}
          <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" style={linkStyle}>
            GitHub
          </a>
          . Anyone can audit, fork, and deploy it on any CosmWasm-compatible chain.
        </div>
        <div style={{
          fontFamily: T.sans, fontSize: 12, color: T.textMuted, lineHeight: 1.5,
          background: T.rowBg, border: `1px solid ${T.borderRow}`, borderRadius: 10, padding: '10px 12px',
        }}>
          This software is provided as-is, with no warranty. By using MEOW you acknowledge
          that you interact with decentralized smart contracts at your own risk. This is not
          a commercial platform and is not operated for profit.
        </div>
        <button
          onClick={onAccept}
          style={{
            minHeight: 48, borderRadius: 14, border: 'none',
            borderBottom: `3px solid ${T.amberEdge}`,
            background: `linear-gradient(180deg, rgba(245, 158, 11, 0.32) 0%, rgba(245, 158, 11, 0.14) 100%)`,
            boxShadow: `inset 0 1px 0 ${T.highlightEdge}`,
            color: T.textAmberBright, fontFamily: T.sans, fontSize: 15, fontWeight: 700,
            cursor: 'pointer', WebkitTapHighlightColor: 'transparent',
          }}
        >
          Understood, don't show again
        </button>
      </div>
    </div>
  )
}

// ponytail: minimal screen transition — crossfade + subtle vertical shift
const screenVariants = {
  enter: { opacity: 0, y: 12 },
  center: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -8 },
}
const screenTransition = { duration: 0.22, ease: [0.25, 0.1, 0.25, 1] }

export function App() {
  useEffect(() => {
    for (const gesture of AUDIO_GESTURES) window.addEventListener(gesture, pokerSound.unlock, true)
    return () => {
      for (const gesture of AUDIO_GESTURES) window.removeEventListener(gesture, pokerSound.unlock, true)
    }
  }, [])

  const disclaimerVisible = useStore((s) => s.disclaimerVisible)
  const hideDisclaimer = useStore((s) => s.hideDisclaimer)

  // Show disclaimer on first visit
  useEffect(() => {
    try { if (!localStorage.getItem(DISCLAIMER_KEY)) useStore.getState().showDisclaimer() } catch {}
  }, [])

  const screen = useStore((s) => s.screen)
  const token = useStore((s) => s.token)
  const setToken = useStore((s) => s.setToken)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const replaceView = useStore((s) => s.replaceView)
  const showToast = useStore((s) => s.showToast)

  const [ready, setReady] = useState(IS_DEV)
  const [initError, setInitError] = useState<string | null>(null)

  // A shared game link opens that game once the player is signed in.
  const linkedGame = useRef<string | null>(IS_DEV ? null : takeLinkedGame())

  /** Signed in: load the player and open where they belong. */
  const enter = useCallback(async (token: string, startParam: string | null) => {
    setToken(token)
    const me = await api.me(token)
    setMe(me)
    if (!startParam && me.activeGameId) {
      // Already seated: straight to the table.
      setScreen('table', { sngId: me.activeGameId, tableId: me.activeGameId })
    } else if (!startParam && me.activeChessMatchId) {
      useStore.getState().setChessMatch(me.activeChessMatchId)
      setScreen('chess-waiting')
    } else if (!startParam) {
      setScreen('lobby')
    } else {
      const sng = await api.sng(token, startParam).catch(() => null)
      const { screen: target, opts, toast } = resolveStartParam(sng)
      if (toast) showToast(toast)
      setScreen(target, opts)
    }
    setReady(true)
  }, [setToken, setMe, setScreen, showToast])

  // A web player who switches Keplr account is signed out: the app never acts
  // for a wallet other than the one Keplr shows.
  const walletAddress = useStore((s) => s.me?.walletAddress ?? null)
  useEffect(() => {
    if (!walletAddress) return
    const signOut = () => {
      if (token) void api.signOut(token)
      savedSession.clear()
      window.location.reload()
    }
    window.addEventListener('keplr_keystorechange', signOut)
    return () => window.removeEventListener('keplr_keystorechange', signOut)
  }, [walletAddress, token])

  useEffect(() => {
    if (IS_DEV) {
      // Dev mode: use mock token and mock user
      void fixturesReady.then(() => {
        setToken('dev-token')
        setMe(MOCK_ME)
        setReady(true)
      })
      return
    }

    // A session saved by an earlier visit skips Connect.
    ;(async () => {
      try {
        const saved = savedSession.get()
        if (saved && (await api.me(saved).then(() => true, () => false))) return await enter(saved, linkedGame.current)
        savedSession.clear()
        // No session: go straight to lobby so tables are visible before connecting.
        setReady(true)
      } catch (err) {
        setInitError(err instanceof Error ? err.message : 'Failed to initialize')
      }
    })()
  }, [enter, setToken, setMe])

  useEffect(() => {
    if (IS_DEV || !token) return
    let active = true
    let refreshing = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      if (refreshing) return
      clearTimeout(timer)
      refreshing = true
      try {
        const me = await api.me(token)
        if (active) setMe(me)
      } catch {
        // Retry on the next poll.
      } finally {
        refreshing = false
      }
      if (active) timer = setTimeout(refresh, 15_000)
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    void refresh()
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [token, setMe])

  // Seat the player as soon as a table they registered for starts, wherever
  // they wandered off to. Only a change counts: a player who busted and left a
  // still-running table keeps the same activeGameId and must not be pulled back.
  const activeGameId = useStore((s) => s.me?.activeGameId ?? null)
  const seenGameRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!ready) return
    const seen = seenGameRef.current
    seenGameRef.current = activeGameId
    if (seen === undefined || !activeGameId || activeGameId === seen) return
    if (screen === 'lobby' || screen === 'history') {
      pokerSound.play('ready', 'table')
      setScreen('table', { sngId: activeGameId, tableId: activeGameId })
    }
  }, [ready, activeGameId, screen, setScreen])

  if (!ready) {
    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'transparent',
          color: initError ? T.textRed : T.textDim,
          fontFamily: T.sans,
          fontSize: 13,
          padding: 24,
          textAlign: 'center',
        }}
      >
        {initError ?? 'Loading...'}
      </div>
    )
  }

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: [
          `radial-gradient(ellipse 100% 55% at 50% -5%, rgba(240, 200, 32, 0.18) 0%, transparent 60%)`,
          `radial-gradient(ellipse 60% 40% at 10% 90%, rgba(140, 100, 255, 0.14) 0%, transparent 55%)`,
          `radial-gradient(ellipse 60% 40% at 90% 80%, rgba(255, 112, 48, 0.09) 0%, transparent 55%)`,
          `linear-gradient(180deg, ${T.base} 0%, ${T.roomVoid} 100%)`,
        ].join(', '),
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Suit watermarks */}
      <div aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 0 }}>
        <span style={{ position: 'absolute', top: '8%', left: '6%', fontSize: 96, opacity: 0.04, color: '#fff', lineHeight: 1 }}>♠</span>
        <span style={{ position: 'absolute', bottom: '10%', right: '8%', fontSize: 112, opacity: 0.04, color: '#e11d48', lineHeight: 1 }}>♥</span>
        <span style={{ position: 'absolute', top: '42%', right: '4%', fontSize: 72, opacity: 0.03, color: '#fff', lineHeight: 1 }}>♦</span>
        <span style={{ position: 'absolute', bottom: '28%', left: '5%', fontSize: 64, opacity: 0.03, color: '#fff', lineHeight: 1 }}>♣</span>
      </div>

      {/* Dev panel */}
      {IS_DEV && (
        <div
          style={{
            display: 'flex',
            gap: 4,
            padding: '4px 8px',
            background: 'rgba(143,166,142,0.16)',
            borderBottom: '1px solid rgba(143,166,142,0.3)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              fontFamily: 'DM Mono, monospace',
              fontSize: 10,
              color: '#8fa68e',
              alignSelf: 'center',
              marginRight: 4,
            }}
          >
            DEV
          </span>
          {(
            [
              { label: 'Lobby', fn: () => setScreen('lobby') },
              {
                label: 'Table',
                fn: () => {
                  replaceView(MOCK_VIEW, 1)
                  setScreen('table', { sngId: 'sng_open_1', tableId: 'tbl_001' })
                },
              },
              {
                label: 'Showdown',
                fn: () => {
                  replaceView(MOCK_VIEW_SHOWDOWN, 2)
                  setScreen('table', { sngId: 'sng_open_1', tableId: 'tbl_001' })
                },
              },
              {
                label: 'Result',
                fn: () => {
                  replaceView(MOCK_VIEW_SHOWDOWN, 3)
                  setScreen('result', { sngId: 'sng_open_1' })
                },
              },
            ] as { label: string; fn: () => void }[]
          ).map(({ label, fn }) => (
            <button
              key={label}
              onClick={fn}
              style={{
                background: 'rgba(143,166,142,0.24)',
                border: '1px solid rgba(143,166,142,0.45)',
                color: '#f1f1ef',
                fontFamily: T.sans,
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: 6,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Screen content */}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        <AnimatePresence mode="wait">
          <motion.div
            key={screen}
            variants={screenVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={screenTransition}
            style={{ height: '100%' }}
          >
            {screen === 'connect' && (
              <Connect onSignedIn={(tok) => {
                void enter(tok, linkedGame.current).catch((err) => {
                  setInitError(err instanceof Error ? err.message : 'Failed to sign in')
                })
              }} />
            )}
            {screen === 'lobby' && <Lobby />}
            {screen === 'waiting' && <WaitingRoom />}
            {screen === 'settings' && <ProfileSettings />}
            <Suspense fallback={<div style={{ height: '100%', background: T.base }} />}>
              {screen === 'history' && <Wallet />}
              {screen === 'table' && <TableScreen />}
              {screen === 'result' && <Result />}
              {screen === 'hand-history' && <HandHistory />}
              {screen === 'chess-waiting' && <ChessWaiting />}
              {screen === 'chess' && <ChessScreen />}
              {screen === 'chess-result' && <ChessResult />}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </div>

      <Toast />
      {disclaimerVisible && <Disclaimer onAccept={() => {
        try { localStorage.setItem(DISCLAIMER_KEY, '1') } catch {}
        hideDisclaimer()
      }} />}
    </div>
  )
}
