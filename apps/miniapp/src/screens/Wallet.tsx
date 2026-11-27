import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { QRCodeSVG } from 'qrcode.react'
import { useStore } from '../store/index.js'
import { api, ApiError } from '../lib/api.js'
import { depositWithKeplr, savedSession } from '../lib/keplr.js'
import { formatAtom, ordinal } from '../lib/atoms.js'
import { Atom, Button, Field, Screen, Segmented, card, inputStyle } from '../components/ui/kit.js'
import { DepositButton } from '../components/ui/DepositButton.js'
import type { WithdrawalRow, GameHistoryItem, LedgerEntry } from '../types.js'
import { T } from '../lib/tokens.js'

type Tab = 'deposit' | 'withdraw' | 'history'
const TABS: { value: Tab; label: string }[] = [
  { value: 'deposit', label: 'Deposit' },
  { value: 'withdraw', label: 'Withdraw' },
  { value: 'history', label: 'History' },
]

// Module-level so it's testable without mounting a component.
export function atomToUatom(atomStr: string): bigint | null {
  const parts = atomStr.trim().split('.')
  if (parts.length > 2 || !parts[0] || !/^\d+$/.test(parts[0])) return null
  if (parts[1] !== undefined && !/^\d+$/.test(parts[1])) return null
  const whole = BigInt(parts[0])
  const fracStr = (parts[1] ?? '').slice(0, 6).padEnd(6, '0')
  return whole * 1_000_000n + BigInt(fracStr)
}

const INVALID_AMOUNT = 'Enter an amount above 0 ATOM with up to 6 decimal places.'

function transferAmount(amount: string): bigint | null {
  if (/\.\d{7}/.test(amount)) return null
  const uatom = atomToUatom(amount)
  return uatom !== null && uatom > 0n ? uatom : null
}

function CopyRow({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed' | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const copy = async () => {
    if (timer.current) clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(value)
      setCopyStatus('copied')
      timer.current = setTimeout(() => setCopyStatus(null), 2000)
    } catch {
      setCopyStatus('failed')
    }
  }
  return (
    <div style={{
      ...card,
      padding: 14,
      gap: 6,
      ...(warn ? { background: T.bgAmber, borderColor: T.borderAmber } : {}),
    }}>
      <div style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 700, color: warn ? T.textAmberBright : T.textMuted }}>
        {label}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{
          flex: 1,
          minWidth: 0,
          fontFamily: T.mono,
          fontVariantNumeric: 'tabular-nums',
          fontSize: warn ? 20 : 13,
          color: T.textPrimary,
          wordBreak: 'break-all',
          lineHeight: 1.4,
          userSelect: 'text',
        }}>
          {value}
        </div>
        <Button
          variant="secondary"
          onClick={copy}
          style={{ flex: '0 0 auto', width: 'auto', minWidth: 78, minHeight: 44, fontSize: 13, color: copyStatus === 'copied' ? T.textGreen : T.textPrimary }}
        >
          {copyStatus === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {copyStatus === 'failed' && (
        <span role="alert" style={{ color: T.textRed, fontSize: 13 }}>Couldn’t copy. Select and copy the text manually.</span>
      )}
    </div>
  )
}

function Deposit({ address, memo }: { address: string; memo: string }) {
  return (
    <div className="deposit-layout">
      <div style={{
        alignSelf: 'center',
        justifySelf: 'start',
        background: '#ffffff',
        borderRadius: 16,
        overflow: 'hidden',
        boxShadow: T.shadowCard,
      }}>
        <QRCodeSVG title="Cosmos Hub deposit address" value={address} size={176} marginSize={4} style={{ display: 'block' }} />
      </div>
      <div className="deposit-details">
        <p style={{ margin: 0, color: T.textSecondary, fontSize: 14 }}>
          Send ATOM on Cosmos Hub. Scan the QR code for the address and enter the memo below before sending.
        </p>
        <CopyRow label="Address" value={address} />
        <CopyRow label="Memo (required)" value={memo} warn />
      </div>
    </div>
  )
}

function AmountInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="0"
        inputMode="decimal"
        disabled={disabled}
        style={{ ...inputStyle, fontSize: 18, paddingRight: 64 }}
      />
      <span style={{
        position: 'absolute',
        right: 12,
        fontFamily: T.mono,
        fontSize: 12,
        fontWeight: 600,
        color: T.textAmber,
        pointerEvents: 'none',
      }}>
        ATOM
      </span>
    </div>
  )
}

function depositErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (message === 'Keplr is not installed') return 'Open this app in a browser with Keplr to deposit.'
  if (/request rejected|user rejected|user denied|user cancelled|user canceled/i.test(message)) {
    return 'You cancelled the deposit in Keplr.'
  }
  if (/insufficient funds|insufficient balance/i.test(message)) {
    return 'Your Keplr wallet needs enough ATOM for the deposit and network fee.'
  }
  if (/requires Cosmos Hub mainnet|deposit RPC must point to Cosmos Hub mainnet|deposits are not available/i.test(message)) {
    return 'Deposits are temporarily unavailable. Try again later.'
  }
  return 'We couldn’t confirm your deposit. Check your wallet activity before trying again.'
}

function KeplrDeposit({ from, memo, onStart, onSuccess }: {
  from: string
  memo: string
  onStart: () => void
  onSuccess: (amountUatom: bigint) => void
}) {
  const [amount, setAmount] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const refreshBalanceAfterDeposit = useStore((s) => s.refreshBalanceAfterDeposit)

  const submit = async () => {
    if (submitting.current) return
    const uatom = transferAmount(amount)
    if (uatom === null) {
      setError(INVALID_AMOUNT)
      return
    }
    submitting.current = true
    setError(null)
    onStart()
    setLoading(true)
    try {
      await depositWithKeplr(await api.config(), from, uatom, memo)
      setAmount('')
      refreshBalanceAfterDeposit()
      onSuccess(uatom)
    } catch (err) {
      setError(depositErrorMessage(err))
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  return (
    <div className="keplr-deposit" style={{ ...card, display: 'var(--keplr-deposit-display, flex)' }}>
      <Field label="Amount">
        <AmountInput value={amount} disabled={loading} onChange={(value) => { setAmount(value); setError(null) }} />
      </Field>
      <DepositButton disabled={loading} onClick={submit}>{loading ? 'Confirm in Keplr…' : 'Deposit with Keplr'}</DepositButton>
      {error && <div role="alert" style={{ gridColumn: '1 / -1', color: T.textRed, fontSize: 14 }}>{error}</div>}
    </div>
  )
}

function DepositConfirmation({ amountUatom, balance, onDismiss }: {
  amountUatom: bigint
  balance: string
  onDismiss: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const reduce = useReducedMotion()

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <motion.dialog
      className="deposit-confirmation"
      ref={dialogRef}
      aria-labelledby="deposit-confirmation-title"
      aria-describedby="deposit-confirmation-amount"
      onCancel={(event) => { event.preventDefault(); onDismiss() }}
      initial={reduce ? false : { opacity: 0, y: 16, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reduce ? undefined : { opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.15 } }}
      transition={{ type: 'spring', stiffness: 340, damping: 27 }}
      style={{
        width: 380, maxWidth: 'calc(100% - 32px)', maxHeight: 'calc(100% - 32px)', margin: 'auto',
        padding: 24, borderRadius: 22, border: `1px solid ${T.border}`, boxShadow: T.shadowModal,
        background: `radial-gradient(ellipse at 50% 0%, ${T.bgGreen}, transparent 55%), ${T.base}`,
        color: T.textPrimary, textAlign: 'center',
      }}
    >
      <motion.span
        aria-hidden="true"
        initial={reduce ? false : { scale: 0.7, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ delay: 0.08, type: 'spring', stiffness: 350, damping: 19 }}
        style={{
          display: 'grid', placeItems: 'center', width: 56, height: 56, margin: '0 auto 14px',
          borderRadius: '50%', background: T.bgGreen, border: `1px solid ${T.textGreen}`,
          color: T.textGreen, fontSize: 26, fontWeight: 700,
        }}
      >✓</motion.span>
      <h2 id="deposit-confirmation-title" style={{ fontFamily: T.syne, fontSize: 22, fontWeight: 800 }}>
        Transfer confirmed
      </h2>
      <p id="deposit-confirmation-amount" style={{ marginTop: 6, fontSize: 14, color: T.textSecondary }}>
        {formatAtom(String(amountUatom))} ATOM confirmed on Cosmos Hub.
        {' '}Your available balance updates once the app credits the transfer.
      </p>
      <div role="status" style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
        margin: '20px 0 16px', padding: '10px 12px', borderRadius: 12, background: T.rowBg,
      }}>
        <span style={{ fontSize: 13, color: T.textMuted }}>Available balance</span>
        <Atom uatom={balance} size={17} free={false} />
      </div>
      <Button onClick={onDismiss}>Done</Button>
    </motion.dialog>
  )
}

function withdrawalErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'BELOW_MIN': {
        const minimum = error.message.match(/^Minimum withdrawal is (\d+(?:\.\d+)?) ATOM/)?.[1]
        return minimum ? `The minimum withdrawal is ${minimum} ATOM.` : 'This amount is below the withdrawal minimum.'
      }
      case 'INVALID_ADDRESS':
      case 'WRONG_PREFIX': return 'Enter a valid Cosmos Hub address.'
      case 'NOT_OWN_WALLET': return 'Withdrawals go to your connected wallet.'
      case 'INSUFFICIENT_BALANCE': return 'Your available balance is too low for this withdrawal.'
      case 'TOO_MANY_PENDING': return 'Wait for your pending withdrawal to finish before trying again.'
      case 'DAILY_LIMIT_REACHED': return 'You can withdraw once per day (UTC).'
    }
    if (error.status === 401) return 'Your session expired. Sign in again to continue.'
    if (error.status === 429) return 'Too many requests. Wait a minute and try again.'
    if (error.status === 503) return 'Withdrawals are temporarily paused. Try again later.'
  }
  return 'We couldn’t confirm your request. Check History or retry the same request.'
}

interface WithdrawalIntent {
  amount: bigint
  address: string
}

function Withdraw({ token, enabled, to, balance, onSuccess }: {
  token: string
  enabled: boolean
  to: string | null
  balance: string
  onSuccess: (withdrawal: WithdrawalRow) => void
}) {
  const [address, setAddress] = useState('')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<WithdrawalIntent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const submitting = useRef(false)
  const request = useRef<(WithdrawalIntent & { key: string }) | null>(null)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { if (review) reviewHeading.current?.focus() }, [review])

  if (!enabled) {
    return <div style={{ color: T.textDim, fontFamily: T.sans, fontSize: 14, textAlign: 'center', paddingTop: 32 }}>Withdrawals are paused</div>
  }

  const reviewWithdrawal = () => {
    const uatom = transferAmount(amount)
    const destination = to ?? address.trim()
    if (uatom === null) return setError(INVALID_AMOUNT)
    if (!destination) return setError('Enter a Cosmos Hub address.')
    const retrying = request.current?.amount === uatom && request.current.address === destination
    if (!retrying && uatom > BigInt(balance)) return setError('Your available balance is too low for this withdrawal.')
    setError(null)
    setReview({ amount: uatom, address: destination })
  }

  const submit = async () => {
    if (!review || submitting.current) return
    submitting.current = true
    setError(null)
    setLoading(true)
    try {
      if (request.current?.amount !== review.amount || request.current.address !== review.address) {
        request.current = { ...review, key: crypto.randomUUID() }
      }
      const withdrawal = await api.createWithdrawal(token, String(review.amount), review.address, request.current.key)
      request.current = null
      setReview(null)
      setAmount('')
      setAddress('')
      onSuccess(withdrawal)
    } catch (err) {
      setError(withdrawalErrorMessage(err))
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const feedback = error && <div role="alert" style={{ color: T.textRed, fontSize: 14 }}>{error}</div>

  if (review) {
    return (
      <div style={card}>
        <h2 ref={reviewHeading} tabIndex={-1} style={{ color: T.textPrimary, fontFamily: T.syne, fontSize: 19 }}>Review withdrawal</h2>
        <dl style={{ display: 'grid', gap: 8, margin: 0, fontSize: 14 }}>
          <div><dt style={{ color: T.textMuted }}>To · Cosmos Hub</dt><dd style={{ margin: 0, color: T.textPrimary, fontFamily: T.mono, overflowWrap: 'anywhere' }}>{review.address}</dd></div>
          <div><dt style={{ color: T.textMuted }}>You receive</dt><dd style={{ margin: 0, color: T.textPrimary }}>{formatAtom(String(review.amount))} ATOM</dd></div>
          <div><dt style={{ color: T.textMuted }}>Network fee</dt><dd style={{ margin: 0, color: T.textPrimary }}>Paid by ATOM Poker</dd></div>
        </dl>
        {feedback}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="secondary" disabled={loading} onClick={() => { setReview(null); setError(null) }}>Edit</Button>
          <Button disabled={loading} onClick={submit}>{loading ? 'Submitting…' : 'Confirm withdrawal'}</Button>
        </div>
      </div>
    )
  }

  return (
    <div style={card}>
      <Field label="To">
        {to
          ? <div style={{ ...inputStyle, display: 'flex', alignItems: 'center', fontFamily: T.mono, fontSize: 13, color: T.textSecondary, wordBreak: 'break-all' }}>{to}</div>
          : <input value={address} onChange={(e) => { setAddress(e.target.value); setError(null) }} placeholder="cosmos1…" style={inputStyle} />}
      </Field>
      <Field label="Amount"><AmountInput value={amount} onChange={(value) => { setAmount(value); setError(null) }} /></Field>
      {feedback}
      <div className="menu-action">
        <Button onClick={reviewWithdrawal}>Review withdrawal</Button>
      </div>
    </div>
  )
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

function Line({ left, sub, right, color }: { left: string; sub: string; right: string; color: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: `1px solid ${T.borderRow}` }}>
      <div>
        <div style={{ fontFamily: T.sans, fontSize: 14, fontWeight: 600, color: T.textPrimary }}>{left}</div>
        <div style={{ fontFamily: T.sans, fontSize: 12, color: T.textDim, marginTop: 2 }}>{sub}</div>
      </div>
      <div style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 14, fontWeight: 500, color }}>{right}</div>
    </div>
  )
}

function gameLine(g: GameHistoryItem) {
  const cost = BigInt(g.buyInUatom) + BigInt(g.feeUatom)
  const payout = BigInt(g.payoutUatom ?? '0')
  const date = day(g.finishedAt ?? g.registeredAt)
  const net = g.status === 'finished' ? payout - cost : g.status === 'cancelled' ? 0n : -cost
  const left = g.status === 'finished' ? (g.finishPlace === 1 ? 'Won' : g.finishPlace ? ordinal(g.finishPlace) : 'Finished')
    : g.status === 'cancelled' ? 'Cancelled' : 'Playing'
  if (cost === 0n) return { left, sub: date, right: 'Free', color: T.textDim }
  const sign = net > 0n ? '+' : net < 0n ? '−' : ''
  return { left, sub: date, right: `${sign}${formatAtom(String(net < 0n ? -net : net))}`, color: net > 0n ? T.textGreen : net < 0n ? T.textRed : T.textDim }
}

const WITHDRAWAL_STATUS: Record<string, { label: string; color: string }> = {
  requested: { label: 'Queued', color: T.textAmber },
  signing: { label: 'Signing', color: T.textAmber },
  broadcast: { label: 'Sending', color: T.textAmber },
  confirmed: { label: 'Sent', color: T.textGreen },
  failed: { label: 'Failed · refunded', color: T.textRed },
  needs_review: { label: 'In review', color: T.textAmber },
}

function History({ token, recentWithdrawal }: { token: string; recentWithdrawal: WithdrawalRow | null }) {
  const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([])
  const [games, setGames] = useState<GameHistoryItem[]>([])
  const [deposits, setDeposits] = useState<LedgerEntry[]>([])
  const [loadError, setLoadError] = useState(false)
  const loaded = useRef(false)

  useEffect(() => {
    const load = async () => {
      const [wRes, gRes, lRes] = await Promise.allSettled([
        api.withdrawals(token),
        api.gameHistory(token),
        api.ledger(token),
      ])
      if (wRes.status === 'fulfilled') setWithdrawals(wRes.value)
      if (gRes.status === 'fulfilled') setGames(gRes.value)
      if (lRes.status === 'fulfilled') setDeposits(lRes.value.entries.filter(e => e.type === 'deposit'))
      const anyFulfilled = wRes.status === 'fulfilled' || gRes.status === 'fulfilled' || lRes.status === 'fulfilled'
      if (anyFulfilled) {
        loaded.current = true
        setLoadError(false)
      } else if (!loaded.current) {
        setLoadError(true)
      }
    }
    void load()
    const id = setInterval(load, 5000)
    return () => clearInterval(id)
  }, [token])

  const visibleWithdrawals = recentWithdrawal && !withdrawals.some((w) => w.id === recentWithdrawal.id)
    ? [recentWithdrawal, ...withdrawals]
    : withdrawals

  if (visibleWithdrawals.length === 0 && games.length === 0 && deposits.length === 0) {
    if (loadError) {
      return <div role="alert" style={{ color: T.textMuted, fontFamily: T.sans, fontSize: 14, textAlign: 'center', paddingTop: 32 }}>Couldn't load history. It will retry automatically.</div>
    }
    return <div style={{ color: T.textDim, fontFamily: T.sans, fontSize: 14, textAlign: 'center', paddingTop: 32 }}>No history</div>
  }

  const rows = [
    ...visibleWithdrawals.map((w) => {
      const s = WITHDRAWAL_STATUS[w.status] ?? { label: 'Pending', color: T.textAmber }
      return { at: w.createdAt, key: w.id, left: 'Withdrawal', sub: `${day(w.createdAt)} · ${s.label}`, right: `−${formatAtom(w.netUatom)}`, color: s.color }
    }),
    ...games.map((g) => ({ at: g.finishedAt ?? g.registeredAt, key: g.id, ...gameLine(g) })),
    ...deposits.map((d) => ({
      at: d.createdAt, key: `dep-${d.id}`, left: 'Deposit', sub: day(d.createdAt),
      right: `+${formatAtom(d.amountUatom)}`, color: T.textGreen,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at))

  return <div>{rows.map(({ key, at: _at, ...row }) => (
    <div key={key} role={key === recentWithdrawal?.id ? 'status' : undefined}><Line {...row} /></div>
  ))}</div>
}

export function Wallet() {
  const token = useStore((s) => s.token)!
  const me = useStore((s) => s.me)
  const setScreen = useStore((s) => s.setScreen)
  const [tab, setTab] = useState<Tab>('deposit')
  const [confirmedDeposit, setConfirmedDeposit] = useState<bigint | null>(null)
  const [recentWithdrawal, setRecentWithdrawal] = useState<WithdrawalRow | null>(null)

  if (!me) return null
  const balance = me.availableBalanceUatom ?? me.balanceUatom

  return (
    <Screen
      onBack={() => setScreen('lobby')}
      title={<>
        <span className="wallet-identity">Wallet</span>
        <span className="wallet-mobile-balance"><Atom uatom={balance} size={22} free={false} /></span>
      </>}
      right={<div className="wallet-identity" role="status" aria-label="Wallet balance" style={{ alignItems: 'center', gap: 10 }}>
        <span style={{ color: T.textMuted, fontSize: 13 }}>Available balance</span>
        <Atom uatom={balance} size={18} free={false} />
      </div>}
    >
      <Segmented options={TABS} value={tab} onChange={setTab} />
      <AnimatePresence>
        {confirmedDeposit !== null && (
          <DepositConfirmation amountUatom={confirmedDeposit} balance={balance} onDismiss={() => setConfirmedDeposit(null)} />
        )}
      </AnimatePresence>
      {tab === 'deposit' && (me.walletAddress
        ? <KeplrDeposit from={me.walletAddress} memo={me.memoCode} onStart={() => setConfirmedDeposit(null)} onSuccess={setConfirmedDeposit} />
        : <Deposit address={me.depositAddress} memo={me.memoCode} />)}
      <div hidden={tab !== 'withdraw'}>
        <Withdraw token={token} enabled={me.withdrawalsEnabled === true} to={me.walletAddress ?? null} balance={balance} onSuccess={(withdrawal) => {
          setRecentWithdrawal(withdrawal)
          setTab((current) => current === 'withdraw' ? 'history' : current)
        }} />
      </div>
      {tab === 'history' && <History token={token} recentWithdrawal={recentWithdrawal} />}
      {me.walletAddress && (
        <div className="wallet-disconnect">
          <Button variant="secondary" onClick={() => { void api.signOut(token); savedSession.clear(); window.location.reload() }}>Disconnect</Button>
        </div>
      )}
    </Screen>
  )
}
