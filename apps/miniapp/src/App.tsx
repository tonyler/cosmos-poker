import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from './store/index.js'
import { api } from './lib/api.js'
import { resolveStartParam } from './lib/startParam.js'
import { Lobby } from './screens/Lobby.js'
import { WaitingRoom } from './screens/WaitingRoom.js'
import { Wallet } from './screens/Wallet.js'
import { TableScreen } from './screens/TableScreen.js'
import { Result } from './screens/Result.js'
import { Toast } from './components/ui/Toast.js'
import { Connect } from './screens/Connect.js'
import { Create } from './screens/Create.js'
import { Message } from './components/ui/ErrorBoundary.js'
import { startTelegram } from './lib/telegram.js'
import { T } from './lib/tokens.js'
import { savedSession } from './lib/keplr.js'
import { MOCK_ME, MOCK_VIEW, MOCK_VIEW_SHOWDOWN } from './lib/fixtures.js'

const IS_DEV = import.meta.env.DEV

export function App() {
  const screen = useStore((s) => s.screen)
  const token = useStore((s) => s.token)
  const setToken = useStore((s) => s.setToken)
  const setMe = useStore((s) => s.setMe)
  const setScreen = useStore((s) => s.setScreen)
  const showToast = useStore((s) => s.showToast)

  const [ready, setReady] = useState(IS_DEV)
  const [initError, setInitError] = useState<string | null>(null)

  const [needsWallet, setNeedsWallet] = useState(false)

  /** Signed in (Telegram or Keplr): load the player and open where they belong. */
  const enter = useCallback(async (token: string, startParam: string | null) => {
    setToken(token)
    const me = await api.me(token)
    setMe(me)
    if (!startParam && me.activeGameId) {
      // Already seated: straight to the table.
      setScreen('table', { sngId: me.activeGameId, tableId: me.activeGameId })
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

    // Production: in Telegram, sign in with Telegram; on the web, with Keplr.
    ;(async () => {
      try {
        const { retrieveLaunchParams, retrieveRawInitData } = await import('@telegram-apps/sdk-react')
        let initDataRaw: string | undefined
        try {
          initDataRaw = retrieveRawInitData()
        } catch {
          initDataRaw = undefined
        }
        if (!initDataRaw) {
          // The web app. A session saved by an earlier visit skips Connect.
          const saved = savedSession.get()
          if (saved && (await api.me(saved).then(() => true, () => false))) return await enter(saved, null)
          savedSession.clear()
          setNeedsWallet(true)
          return
        }
        await startTelegram()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const lp = retrieveLaunchParams() as any
        const startParam: string | null = lp.tgWebAppStartParam ?? lp.startParam ?? null
        const { token } = await api.session(initDataRaw)
        await enter(token, startParam)
      } catch (err) {
        setInitError(err instanceof Error ? err.message : 'Failed to initialize')
      }
    })()
  }, [enter, setToken, setMe])

  // Deposits are credited asynchronously by the chain watcher. Keep the
  // displayed balance current, and quicker while the wallet is open: that is
  // where a player waits for a deposit to land.
  const watchingWallet = screen === 'wallet'
  useEffect(() => {
    if (IS_DEV || !token) return
    let active = true
    const refresh = () => {
      api.me(token).then((me) => { if (active) setMe(me) }).catch(() => {})
    }
    refresh()
    const timer = setInterval(refresh, watchingWallet ? 5_000 : 15_000)
    return () => { active = false; clearInterval(timer) }
  }, [token, setMe, watchingWallet])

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
    if (screen === 'lobby' || screen === 'wallet') setScreen('table', { sngId: activeGameId, tableId: activeGameId })
  }, [ready, activeGameId, screen, setScreen])

  if (needsWallet && !ready) {
    return (
      <>
        <Connect onSignedIn={(token) => { void enter(token, null).then(() => setNeedsWallet(false), (err) => setInitError(err instanceof Error ? err.message : 'Failed to sign in')) }} />
        <Toast />
      </>
    )
  }

  // Signing in takes a moment: plain background until then, so nothing flashes.
  if (!ready) {
    return initError
      ? <Message text={initError} tone="error" action="Retry" onAction={() => window.location.reload()} />
      : <div style={{ height: '100%', background: T.base }} />
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.base, overflow: 'hidden' }}>
      {IS_DEV && <DevPanel />}
      <div style={{ flex: 1, overflow: 'hidden' }}>
        {screen === 'lobby' && <Lobby />}
        {screen === 'create' && <Create />}
        {screen === 'waiting' && <WaitingRoom />}
        {screen === 'wallet' && <Wallet />}
        {screen === 'table' && <TableScreen />}
        {screen === 'result' && <Result />}
      </div>
      <Toast />
    </div>
  )
}

/** Dev only: jump between screens with mock data. */
function DevPanel() {
  const setScreen = useStore((s) => s.setScreen)
  const replaceView = useStore((s) => s.replaceView)
  const links: [string, () => void][] = [
    ['Lobby', () => setScreen('lobby')],
    ['Table', () => { replaceView(MOCK_VIEW, 1); setScreen('table', { sngId: 'sng_open_1', tableId: 'tbl_001' }) }],
    ['Showdown', () => { replaceView(MOCK_VIEW_SHOWDOWN, 2); setScreen('table', { sngId: 'sng_open_1', tableId: 'tbl_001' }) }],
    ['Result', () => { replaceView(MOCK_VIEW_SHOWDOWN, 3); setScreen('result', { sngId: 'sng_open_1' }) }],
  ]
  return (
    <div style={{ display: 'flex', gap: 4, padding: '4px 8px', background: T.bgPurple, borderBottom: `1px solid ${T.border}`, flexShrink: 0, flexWrap: 'wrap' }}>
      {links.map(([label, go]) => (
        <button key={label} onClick={go} style={{ background: T.bgPurple, border: `1px solid ${T.border}`, color: T.textPrimary, fontFamily: T.ui, fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 6, cursor: 'pointer' }}>{label}</button>
      ))}
    </div>
  )
}
