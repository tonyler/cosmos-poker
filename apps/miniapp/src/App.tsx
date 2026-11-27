import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from './store/index.js'
import { api } from './lib/api.js'
import { resolveStartParam, takeLinkedGame } from './lib/startParam.js'
import { Lobby } from './screens/Lobby.js'
import { WaitingRoom } from './screens/WaitingRoom.js'
import { Toast } from './components/ui/Toast.js'
import { Connect } from './screens/Connect.js'
import { ProfileSettings } from './screens/ProfileSettings.js'
import { savedSession } from './lib/keplr.js'
import { MOCK_ME, MOCK_VIEW, MOCK_VIEW_SHOWDOWN } from './lib/fixtures.js'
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

export function App() {
  useEffect(() => {
    for (const gesture of AUDIO_GESTURES) window.addEventListener(gesture, pokerSound.unlock, true)
    return () => {
      for (const gesture of AUDIO_GESTURES) window.removeEventListener(gesture, pokerSound.unlock, true)
    }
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

  const [needsWallet, setNeedsWallet] = useState(false)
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
      // Between tournament rounds: back to the tournament I'm still in.
      const games = await api.sngs(token).catch(() => [])
      const live = games.find((g) => g.startsAt && g.status === 'running' && g.myRegistered && g.myFinishPlace == null)
      if (live) setScreen('waiting', { sngId: live.id })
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
      setToken('dev-token')
      setMe(MOCK_ME)
      setReady(true)
      return
    }

    // A session saved by an earlier visit skips Connect.
    ;(async () => {
      try {
        const saved = savedSession.get()
        if (saved && (await api.me(saved).then(() => true, () => false))) return await enter(saved, linkedGame.current)
        savedSession.clear()
        if (document.querySelector('[data-landing]')) {
          delete document.documentElement.dataset.appActive
          const rootEl = document.getElementById('root')
          if (rootEl) rootEl.hidden = true
          return
        }
        setNeedsWallet(true)
      } catch (err) {
        setInitError(err instanceof Error ? err.message : 'Failed to initialize')
      }
    })()
  }, [enter, setToken, setMe])

  const watchingWallet = screen === 'wallet'
  const balanceRefreshUntil = useStore((s) => s.balanceRefreshUntil)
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
      if (active) {
        // The chain watcher credits the deposit after its transaction lands.
        const delay = Date.now() < balanceRefreshUntil ? 1_500 : watchingWallet ? 5_000 : 15_000
        timer = setTimeout(refresh, delay)
      }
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
  }, [token, setMe, watchingWallet, balanceRefreshUntil])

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
    if (screen === 'lobby' || screen === 'wallet') {
      pokerSound.play('ready', 'table')
      setScreen('table', { sngId: activeGameId, tableId: activeGameId })
    }
  }, [ready, activeGameId, screen, setScreen])

  if (needsWallet && !ready) {
    return (
      <>
        <Connect onSignedIn={(token) => { void enter(token, linkedGame.current).then(() => setNeedsWallet(false), (err) => setInitError(err instanceof Error ? err.message : 'Failed to sign in')) }} />
        <Toast />
      </>
    )
  }

  if (!ready) {
    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: T.base,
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
        background: T.base,
        overflow: 'hidden',
      }}
    >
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
      <div style={{ flex: 1, overflow: 'hidden' }}>
        {screen === 'lobby' && <Lobby />}
        {screen === 'waiting' && <WaitingRoom />}
        {screen === 'settings' && <ProfileSettings />}
        <Suspense fallback={<div style={{ height: '100%', background: T.base }} />}>
          {screen === 'wallet' && <Wallet />}
          {screen === 'table' && <TableScreen />}
          {screen === 'result' && <Result />}
          {screen === 'hand-history' && <HandHistory />}
          {screen === 'chess-waiting' && <ChessWaiting />}
          {screen === 'chess' && <ChessScreen />}
          {screen === 'chess-result' && <ChessResult />}
        </Suspense>
      </div>

      <Toast />
    </div>
  )
}
