import { useState, useEffect, useRef } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { formatAtom } from '../lib/atoms.js'
import type { WithdrawalRow, GameHistoryItem } from '../types.js'
import { T } from '../lib/tokens.js'

type Tab = 'deposit' | 'withdraw' | 'history' | 'chips'

// ponytail: module-level so it's testable without mounting a component
export function atomToUatom(atomStr: string): bigint | null {
  const parts = atomStr.trim().split('.')
  if (parts.length > 2 || !parts[0] || !/^\d+$/.test(parts[0])) return null
  if (parts[1] !== undefined && !/^\d+$/.test(parts[1])) return null
  const whole = BigInt(parts[0])
  const fracStr = (parts[1] ?? '').slice(0, 6).padEnd(6, '0')
  return whole * 1_000_000n + BigInt(fracStr)
}

function DepositTab({ depositAddress, memoCode }: { depositAddress: string; memoCode: string }) {
  const [copied, setCopied] = useState<'address' | 'memo' | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
  }, [])

  const copy = async (text: string, type: 'address' | 'memo') => {
    await navigator.clipboard.writeText(text)
    setCopied(type)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(null), 2000)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Memo warning — most prominent element */}
      <div
        style={{
          background: T.bgAmber,
          border: `1px solid ${T.borderAmber}`,
          borderRadius: 12,
          padding: 16,
        }}
      >
        <div
          style={{
            fontFamily: T.syne,
            fontSize: 13,
            fontWeight: 800,
            color: T.textAmber,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            marginBottom: 8,
          }}
        >
          ⚠ Memo Required
        </div>
        <div
          style={{
            fontFamily: T.syne,
            fontSize: 12,
            color: T.textAmberBright,
            marginBottom: 12,
            lineHeight: 1.5,
          }}
        >
          Include this memo when sending or your funds will be lost.
        </div>
        <div
          style={{
            fontFamily: T.mono,
            fontSize: 22,
            fontWeight: 500,
            color: T.textPrimary,
            textAlign: 'center',
            letterSpacing: '0.04em',
            padding: '10px 0',
          }}
        >
          {memoCode}
        </div>
        <button
          onClick={() => copy(memoCode, 'memo')}
          style={{
            width: '100%',
            background: copied === 'memo' ? T.green : T.bgAmber,
            border: `1px solid ${copied === 'memo' ? T.green : T.borderAmber}`,
            borderRadius: 8,
            color: T.textPrimary,
            fontFamily: T.syne,
            fontSize: 12,
            fontWeight: 700,
            padding: '8px 0',
            cursor: 'pointer',
            transition: 'background 0.2s, border-color 0.2s',
          }}
        >
          {copied === 'memo' ? 'Copied!' : 'Copy Memo'}
        </button>
      </div>

      {/* QR + address */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          background: T.cardBg,
          border: `1px solid ${T.border}`,
          borderRadius: 12,
          padding: 16,
        }}
      >
        <div
          style={{
            fontFamily: T.syne,
            fontSize: 13,
            fontWeight: 700,
            color: T.textDim,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
          }}
        >
          Deposit Address
        </div>
        <div style={{ background: '#fff', padding: 8, borderRadius: 8 }}>
          <QRCodeSVG value={depositAddress} size={160} />
        </div>
        <div
          style={{
            fontFamily: T.mono,
            fontSize: 12,
            color: T.textMuted,
            wordBreak: 'break-all',
            textAlign: 'center',
            lineHeight: 1.6,
          }}
        >
          {depositAddress}
        </div>
        <button
          onClick={() => copy(depositAddress, 'address')}
          style={{
            width: '100%',
            background: copied === 'address' ? T.green : T.bgPurple,
            border: `1px solid ${copied === 'address' ? T.green : T.borderStrong}`,
            borderRadius: 8,
            color: T.textPrimary,
            fontFamily: T.syne,
            fontSize: 12,
            fontWeight: 700,
            padding: '8px 0',
            cursor: 'pointer',
            transition: 'background 0.2s, border-color 0.2s',
          }}
        >
          {copied === 'address' ? 'Copied!' : 'Copy Address'}
        </button>
      </div>
    </div>
  )
}

function ChipsTab() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{
        background: T.bgPurple,
        border: `1px solid ${T.border}`,
        borderRadius: 16,
        padding: 24,
        textAlign: 'center',
      }}>
        <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textDim, letterSpacing: '0.04em', textTransform: 'uppercase', marginBottom: 12 }}>
          Table Chips
        </div>
        <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textSecondary, lineHeight: 1.6 }}>
          Chips are used only inside a tournament. Every player receives the table’s configured starting stack when the game begins. They are not a wallet token, have no fixed ATOM exchange rate, and cannot be withdrawn.
        </div>
      </div>
    </div>
  )
}

function WithdrawTab({ token, enabled, onSuccess }: { token: string; enabled: boolean; onSuccess: () => void }) {
  const [address, setAddress] = useState('')
  const [amount, setAmount] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const idempotencyKey = useRef<string | null>(null)
  const showToast = useStore((s) => s.showToast)

  if (!enabled) {
    return (
      <div style={{ background: T.bgAmber, border: `1px solid ${T.borderAmber}`, borderRadius: 12, padding: 16, fontFamily: T.syne, fontSize: 13, color: T.textAmberBright, lineHeight: 1.55 }}>
        Withdrawals are temporarily unavailable while the secure payout wallet is being configured.
      </div>
    )
  }

  const handleSubmit = async () => {
    setError(null)
    const uatom = atomToUatom(amount)
    if (uatom === null || uatom <= 0n) {
      setError('Invalid amount')
      return
    }
    if (!address.trim()) {
      setError('Address required')
      return
    }
    setLoading(true)
    try {
      idempotencyKey.current ??= crypto.randomUUID()
      await api.createWithdrawal(token, String(uatom), address.trim(), idempotencyKey.current)
      showToast('Withdrawal submitted')
      setAddress('')
      setAmount('')
      idempotencyKey.current = null
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Withdrawal failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div
          style={{
            background: T.bgRed,
            border: `1px solid ${T.borderRed}`,
            borderRadius: 8,
            padding: '10px 12px',
            fontFamily: T.syne,
            fontSize: 13,
            color: T.textRed,
            fontWeight: 600,
            lineHeight: 1.4,
          }}
        >
          {error}
        </div>
      )}
      <div>
        <label
          style={{
            display: 'block',
            fontFamily: T.syne,
            fontSize: 13,
            fontWeight: 700,
            color: T.textDim,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            marginBottom: 6,
          }}
        >
          Destination Address
        </label>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="cosmos1..."
          style={{
            width: '100%',
            background: T.inputBg,
            border: `1px solid ${T.border}`,
            borderRadius: 10,
            color: T.textPrimary,
            fontFamily: T.mono,
            fontSize: 13,
            padding: '12px 14px',
            outline: 'none',
            boxSizing: 'border-box',
          }}
        />
      </div>

      <div>
        <label
          style={{
            display: 'block',
            fontFamily: T.syne,
            fontSize: 13,
            fontWeight: 700,
            color: T.textDim,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            marginBottom: 6,
          }}
        >
          Amount (ATOM)
        </label>
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.0"
          type="number"
          min="0"
          step="0.000001"
          style={{
            width: '100%',
            background: T.inputBg,
            border: `1px solid ${T.border}`,
            borderRadius: 10,
            color: T.textPrimary,
            fontFamily: T.mono,
            fontSize: 18,
            padding: '12px 14px',
            outline: 'none',
            boxSizing: 'border-box',
          }}
        />
      </div>

      <button
        onClick={handleSubmit}
        disabled={loading}
        style={{
          width: '100%',
          background: loading ? T.bgPurple : T.purple,
          border: `1px solid ${loading ? T.border : T.purple}`,
          borderRadius: 12,
          color: loading ? T.textMuted : T.textPrimary,
          fontFamily: T.syne,
          fontSize: 14,
          fontWeight: 800,
          letterSpacing: '0.02em',
          padding: '14px 0',
          cursor: loading ? 'not-allowed' : 'pointer',
          transition: 'background 0.2s, color 0.2s',
          WebkitTapHighlightColor: 'transparent',
        }}
      >
        {loading ? 'Submitting…' : 'Withdraw ATOM'}
      </button>
    </div>
  )
}

const sectionHeader: React.CSSProperties = {
  fontFamily: T.syne,
  fontSize: 13,
  fontWeight: 700,
  color: T.textDim,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  marginBottom: 8,
}

function HistoryTab({ token }: { token: string }) {
  const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([])
  const [games, setGames] = useState<GameHistoryItem[]>([])

  useEffect(() => {
    const fetch = () => {
      api.withdrawals(token).then(setWithdrawals).catch(() => {})
      api.gameHistory(token).then(setGames).catch(() => {})
    }
    fetch()
    const id = setInterval(fetch, 5000)
    return () => clearInterval(id)
  }, [token])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {withdrawals.length > 0 && (
        <div>
          <div style={sectionHeader}>Withdrawals</div>
          {withdrawals.map((w) => {
            const statusColor = w.status === 'completed' ? T.green
              : w.status === 'failed' ? T.red
              : T.textAmber
            const statusLabel = w.status === 'completed' ? 'Confirmed'
              : w.status === 'failed' ? 'Failed, refunded'
              : w.status === 'needs_review' ? 'Needs review'
              : 'Processing'
            return (
              <div
                key={w.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: `1px solid ${T.borderRow}`,
                }}
              >
                <div>
                  <div style={{ fontFamily: T.mono, fontSize: 13, color: T.textRed, fontWeight: 500 }}>
                    -{formatAtom(w.netUatom)} ATOM
                  </div>
                  <div style={{ fontFamily: T.mono, fontSize: 12, color: T.textDim, marginTop: 2 }}>
                    {w.toAddress.slice(0, 16)}…
                  </div>
                </div>
                <div style={{
                  fontFamily: T.syne, fontSize: 12, fontWeight: 700, color: statusColor,
                  textTransform: 'uppercase', letterSpacing: '0.03em', alignSelf: 'center',
                }}>
                  {statusLabel}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div>
        <div style={sectionHeader}>Table history</div>
        {games.length === 0 && (
          <div style={{ fontFamily: T.syne, fontSize: 13, color: T.textDim, textAlign: 'center', padding: '24px 0' }}>
            No tables played yet
          </div>
        )}
        {games.map((game) => {
          const buyIn = BigInt(game.buyInUatom)
          const fee = BigInt(game.feeUatom)
          const total = buyIn + fee
          const free = total === 0n
          const finished = game.status === 'finished'
          const won = game.finishPlace === 1
          const payout = BigInt(game.payoutUatom ?? '0')
          const enteredDate = new Date(game.registeredAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
          const finishedDate = game.finishedAt ? new Date(game.finishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null
          return (
            <div key={game.id} style={{ borderBottom: `1px solid ${T.borderRow}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0' }}>
                <div>
                  <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: T.textSecondary }}>Entered {free ? 'free table' : 'table'}</div>
                  <div style={{ fontFamily: T.syne, fontSize: 12, color: T.textDim, marginTop: 2 }}>
                    {free ? 'Free' : `Buy-in ${formatAtom(game.buyInUatom)} ATOM${fee > 0n ? ` + ${formatAtom(game.feeUatom)} fee` : ''}`} · {enteredDate}
                  </div>
                </div>
                <div style={{ fontFamily: T.mono, fontSize: 13, fontWeight: 700, color: free ? T.textDim : T.textRed }}>{free ? '+0 ATOM' : `-${formatAtom(total.toString())} ATOM`}</div>
              </div>
              {finished && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 0 12px' }}>
                  <div>
                    <div style={{ fontFamily: T.syne, fontSize: 13, fontWeight: 700, color: won ? T.textGreen : T.textSecondary }}>{won ? `Won ${free ? 'free table' : 'table'}` : `Lost ${free ? 'free table' : 'table'}`}</div>
                    <div style={{ fontFamily: T.syne, fontSize: 12, color: T.textDim, marginTop: 2 }}>{finishedDate}</div>
                  </div>
                  <div style={{ fontFamily: T.mono, fontSize: 13, fontWeight: 700, color: payout > 0n ? T.textGreen : T.textDim }}>+{formatAtom(game.payoutUatom ?? '0')} ATOM</div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Wallet() {
  const token = useStore((s) => s.token)!
  const me = useStore((s) => s.me)
  const setScreen = useStore((s) => s.setScreen)
  const [tab, setTab] = useState<Tab>('deposit')

  if (!me) return null

  const tabs: { key: Tab; label: string }[] = [
    { key: 'deposit', label: 'Deposit' },
    { key: 'withdraw', label: 'Withdraw' },
    { key: 'history', label: 'History' },
    { key: 'chips', label: 'Chips' },
  ]

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: '#0d0b1e',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '20px 20px 0',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 16,
          }}
        >
          <div style={{ fontFamily: T.syne, fontSize: 20, fontWeight: 800, color: T.textPrimary }}>
            Wallet
          </div>
          <button
            onClick={() => setScreen('lobby')}
            style={{
              background: 'transparent',
              border: 'none',
              color: T.textMuted,
              fontFamily: T.syne,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            ← Back
          </button>
        </div>

        {/* Tabs */}
        <div style={{ display: 'flex', borderBottom: `1px solid ${T.borderRow}` }}>
          {tabs.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              style={{
                flex: 1,
                padding: '10px 0',
                background: 'transparent',
                border: 'none',
                borderBottom: tab === key ? `2px solid ${T.purple}` : '2px solid transparent',
                color: tab === key ? T.textPurple : T.textDim,
                fontFamily: T.syne,
                fontSize: 13,
                fontWeight: 700,
                cursor: 'pointer',
                transition: 'color 0.15s',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '20px 16px 32px',
        }}
      >
        {tab === 'deposit' && (
          <DepositTab depositAddress={me.depositAddress} memoCode={me.memoCode} />
        )}
        {tab === 'withdraw' && (
          <WithdrawTab token={token} enabled={me.withdrawalsEnabled === true} onSuccess={() => setTab('history')} />
        )}
        {tab === 'history' && <HistoryTab token={token} />}
        {tab === 'chips' && <ChipsTab />}
      </div>
    </div>
  )
}
