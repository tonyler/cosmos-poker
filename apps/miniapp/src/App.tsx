import { type ComponentType, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from './store/index.js'
import { api } from './lib/api.js'
import { chessApi } from './lib/chessApi.js'
import { resolveStartParam, takeLinkedGame } from './lib/startParam.js'
import { Lobby } from './screens/Lobby.js'
import { gameById, GAMES } from './games/registry.js'
import { Toast } from './components/ui/Toast.js'
import { Connect } from './screens/Connect.js'
import { ProfileSettings } from './screens/ProfileSettings.js'
import { savedSession } from './lib/keplr.js'
import { LoungeStage } from './lounge/LoungeStage.js'
import { MoneyInfo } from './lounge/MoneyInfo.js'
import { Row, Tile } from './lounge/ui.js'
// Dev fixtures loaded dynamically so they're tree-shaken from production builds.
// The promise resolves before first render because the IS_DEV useEffect awaits it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let MOCK_ME: any, MOCK_VIEW: any, MOCK_VIEW_SHOWDOWN: any
const fixturesReady = import.meta.env.DEV
  ? import('./lib/fixtures.js').then((f) => { MOCK_ME = f.MOCK_ME; MOCK_VIEW = f.MOCK_VIEW; MOCK_VIEW_SHOWDOWN = f.MOCK_VIEW_SHOWDOWN })
  : Promise.resolve()
import { pokerSound } from './lib/sound.js'
import { T } from './lib/tokens.js'
import type { GameModule } from './games/types.js'

// ponytail: lazy-loaded so it stays out of the initial bundle
const Wallet = lazy(() => import('./screens/Wallet.js').then(m => ({ default: m.Wallet })))

const IS_DEV = import.meta.env.DEV
const AUDIO_GESTURES = ['pointerup', 'touchend', 'click', 'keydown'] as const
// v2: the money terms changed to operator custody, so everyone sees them again.
const DISCLAIMER_KEY = 'meow:disclaimer-ack:v2'
// Screens before a game share the lounge and its 3D table.
const GAME_LOUNGE = Object.assign({}, ...GAMES.map((game) => game.loungeScreens)) as GameModule['loungeScreens']
const LOUNGE_SCREENS = new Set<string>(['connect', 'lobby', 'settings', ...Object.keys(GAME_LOUNGE)])
const GAME_SCREENS = GAMES.flatMap((game) => Object.entries(game.screens) as [string, ComponentType][])

function Disclaimer({ onAccept }: { onAccept: () => void }) {
  return (
    <div className="lg-overlay">
      <div className="lg-dialog" role="dialog" aria-modal="true" aria-label="Welcome to MEOW">
        <h2>Welcome to MEOW</h2>
        <MoneyInfo />
        <Row tone="main" lead={<Tile icon="check" />} title="Got it" onClick={onAccept} />
      </div>
    </div>
  )
}

// Quick crossfade: the next screen is usable almost at once.
const screenVariants = {
  enter: { opacity: 0, y: 8 },
  center: { opacity: 1, y: 0 },
  exit: { opacity: 0, transition: { duration: 0.07 } },
}
const screenTransition = { duration: 0.16, ease: [0.22, 1, 0.36, 1] }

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
  const lobbyGame = useStore((s) => s.lobbyGame)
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

  // Leaving the chess waiting screen keeps the match open, so bring the player
  // back the moment an opponent joins: their clock is already running.
  const chessMatchId = useStore((s) => s.chessMatchId)
  const awaitedChess = useRef<string | null>(null)
  useEffect(() => {
    if (screen === 'chess-waiting') awaitedChess.current = chessMatchId
    if (screen === 'chess') awaitedChess.current = null
    const id = awaitedChess.current
    if (!token || !id || !['lobby', 'history', 'settings', 'waiting'].includes(screen)) return
    let active = true
    const timer = setInterval(() => {
      void chessApi.match(token, id).then((match) => {
        if (!active || match.status === 'open') return
        awaitedChess.current = null
        if (match.status !== 'running') return
        pokerSound.play('ready', 'table')
        useStore.getState().setChessMatch(id)
        setScreen('chess')
      }, () => {})
    }, 3000)
    return () => { active = false; clearInterval(timer) }
  }, [screen, token, chessMatchId, setScreen])

  if (!ready) {
    return (
      <div className="lg" data-screen="connect" style={{ height: '100%' }}>
        <div className="lg-splash" role="status">
          <img src="logo.png" alt="" />
          <span className={initError ? 'lg-error' : 'lg-status'}>{initError ?? 'Setting the table…'}</span>
        </div>
      </div>
    )
  }

  const lounge = LOUNGE_SCREENS.has(screen)
  const view = screen === 'connect' ? 'home' : GAME_LOUNGE[screen] ?? gameById(lobbyGame).view

  return (
    <div
      className={lounge ? 'lg' : undefined}
      data-screen={screen}
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: lounge ? undefined : T.base,
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {lounge && <LoungeStage view={view} />}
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
            position: 'relative',
            zIndex: 1,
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
      <div style={{ flex: 1, overflow: 'auto', position: 'relative', zIndex: 1 }}>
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
            {screen === 'settings' && <ProfileSettings />}
            <Suspense fallback={<div style={{ height: '100%', background: 'transparent' }} />}>
              {screen === 'history' && <Wallet />}
              {GAME_SCREENS.map(([id, GameScreen]) => screen === id && <GameScreen key={id} />)}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </div>

      <Toast />
      {/* Never over a game screen, which has dialogs of its own. */}
      {disclaimerVisible && lounge && <Disclaimer onAccept={() => {
        try { localStorage.setItem(DISCLAIMER_KEY, '1') } catch {}
        hideDisclaimer()
      }} />}
    </div>
  )
}
