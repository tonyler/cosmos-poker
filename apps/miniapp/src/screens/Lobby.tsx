import { useState, useEffect } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { keplr, signInWithKeplr } from '../lib/keplr.js'
import { gameById, GAMES } from '../games/registry.js'
import { Hero, Row, Tile } from '../lounge/ui.js'
import { PendingEntry } from '../components/lobby/PendingEntry.js'
import { useWalletEscrow } from '../lounge/useWalletEscrow.js'

const GITHUB_URL = 'https://github.com/tonyler/cosmos-poker'

export function Lobby() {
  const token = useStore((s) => s.token)
  const me = useStore((s) => s.me)
  const setMe = useStore((s) => s.setMe)
  const setToken = useStore((s) => s.setToken)
  const setScreen = useStore((s) => s.setScreen)
  const showToast = useStore((s) => s.showToast)
  const lobbyGame = useStore(s => s.lobbyGame)
  const setLobbyGame = useStore(s => s.setLobbyGame)
  const paying = useStore((s) => s.paying)
  const paidOpen = useWalletEscrow()
  const [connecting, setConnecting] = useState(false)
  const still = useReducedMotion() ?? false
  const game = gameById(lobbyGame)

  useEffect(() => {
    if (!token) return
    let active = true
    const load = () => { api.me(token).then((m) => { if (active) setMe(m) }).catch(() => {}) }
    load()
    const id = setInterval(load, 3000)
    return () => { active = false; clearInterval(id) }
  }, [token, setMe])

  const connectWallet = async () => {
    if (connecting) return
    if (!keplr()) {
      window.open('https://www.keplr.app/get', '_blank', 'noopener')
      return
    }
    setConnecting(true)
    try {
      const tok = await signInWithKeplr(await api.config())
      setToken(tok)
      const m = await api.me(tok)
      setMe(m)
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Couldn't connect")
    } finally {
      setConnecting(false)
    }
  }
  const shortWallet = me?.walletAddress
    ? `${me.walletAddress.slice(0, 8)}…${me.walletAddress.slice(-4)}`
    : ''
  const profileLabel = me?.displayName ?? me?.username ?? me?.firstName ?? ''
  const profileDisplayName = profileLabel || shortWallet || 'Profile'
  const profileInitials = (profileLabel || me?.walletAddress || '').replace(/^cosmos1/i, '').slice(0, 2).toUpperCase()

  return (
    // A disabled fieldset locks every row while a payment is being confirmed.
    <fieldset className="lg-page lg-lock" disabled={paying}>
      <header className="lg-head">
        <div className="lg-brand">
          <img src="logo.png" alt="MEOW" />
          <span aria-hidden>MEOW</span>
        </div>

        <nav className="lg-tabs" aria-label="Game">
          {GAMES.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={game.id === id} onClick={() => setLobbyGame(id)}>
              {game.id === id && <motion.i layoutId="lg-tab" aria-hidden transition={still ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 32 }} />}
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </header>

      <div className="lg-scroll">
        <Hero title={game.title} />

        <div className="lg-col">
          <main className="lg-panel">
            {!me && (
              <Row
                tone="main" lead={<Tile icon="wallet" />} title={connecting ? 'Connecting…' : 'Connect wallet'}
                disabled={connecting} onClick={() => void connectWallet()}
              />
            )}
            <PendingEntry />
            <game.Lobby paidOpen={paidOpen} />
          </main>

          <nav className="lg-panel" aria-label="Menu">
            {me && (
              <Row
                lead={<span className="lg-avatar">{me.customPhoto ? <img src={me.customPhoto} alt="" /> : profileInitials || 'ME'}</span>}
                title={profileDisplayName} label={`Profile: ${profileDisplayName}`} onClick={() => setScreen('settings')}
              />
            )}
            <Row lead={<Tile icon="github" />} title="GitHub" onClick={() => window.open(GITHUB_URL, '_blank', 'noopener,noreferrer')} />
          </nav>
        </div>
      </div>
    </fieldset>
  )
}
