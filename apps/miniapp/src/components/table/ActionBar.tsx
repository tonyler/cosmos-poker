import { useState, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import type { ActionType, ClientView, LegalAction, WsStatus } from '../../types.js'
import { T } from '../../lib/tokens.js'


interface ActionBarProps {
  view: ClientView
  wsStatus: WsStatus
  onAction: (action: ActionType, amount?: number) => boolean
  onExitAfterBust?: () => void
  onBack?: () => void
  seq: number
  actionResultVersion?: number
}

interface SliderPanelProps {
  legalAction: LegalAction
  /** Chips I already have in front of me this street. */
  myBet: number
  /** The street's bet to match, and what I need to call it. */
  currentBet: number
  callAmount: number
  potTotal: number
  /** Called with the chips to add (what the engine takes). */
  onConfirm: (amount: number) => void
  onCancel: () => void
}

/** Sizing a bet or raise. Every amount shown is the total I bet to, as
 * players count it; the engine gets the chips to add. */
function SliderPanel({ legalAction, myBet, currentBet, callAmount, potTotal, onConfirm, onCancel }: SliderPanelProps) {
  const min = myBet + (legalAction.minAmount ?? 0)
  const max = myBet + (legalAction.maxAmount ?? legalAction.minAmount ?? 0)
  const [amount, setAmount] = useState(min)
  // Raw text while user is typing; null = show numeric amount
  const [raw, setRaw] = useState<string | null>(null)

  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  // A pot-sized raise: call first, then raise by the pot that makes.
  const potRaise = (fraction: number) => clamp(currentBet + Math.floor((potTotal + callAmount) * fraction))
  const halfPot = potRaise(0.5)
  const pot = potRaise(1)

  const resolveAmount = () =>
    raw !== null ? (isNaN(parseInt(raw, 10)) ? min : clamp(parseInt(raw, 10))) : amount

  const commitRaw = () => {
    if (raw !== null) {
      setAmount(resolveAmount())
      setRaw(null)
    }
  }

  return (
    <motion.div
      initial={{ y: 14, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.15, ease: 'easeOut' }}
      style={{
        // Floats over the bottom of the felt: opening it must not resize the table.
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: '100%',
        zIndex: 50,
        padding: '12px 16px',
        background: T.sheetBg,
        backdropFilter: 'blur(8px)',
        borderRadius: '16px 16px 0 0',
        borderTop: `1px solid ${T.border}`,
      }}
    >
      {/* Preset buttons */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
        {[
          { label: 'Min', value: min },
          { label: '½ Pot', value: halfPot },
          { label: 'Pot', value: pot },
          { label: 'All In', value: max },
        ].map(({ label, value }) => (
          <button
            key={label}
            onClick={() => { setRaw(null); setAmount(value) }}
            style={{
              flex: 1,
              height: 40,
              borderRadius: 8,
              border: `1px solid ${amount === value && raw === null ? T.textPurple : T.borderRow}`,
              background: amount === value && raw === null ? T.bgPurple : T.inputBg,
              color: T.textPrimary,
              fontSize: 11,
              fontFamily: T.ui,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2,
            }}
          >
            <span>{label}</span>
            <span style={{ fontFamily: T.mono, fontSize: 11, opacity: 0.8 }}>{value.toLocaleString()}</span>
          </button>
        ))}
      </div>

      {/* Slider */}
      <input
        type="range"
        min={min}
        max={max}
        value={amount}
        onChange={(e) => { setRaw(null); setAmount(Number(e.target.value)) }}
        style={{ width: '100%', marginBottom: 10, accentColor: T.purple }}
      />

      {/* Editable amount — type="text" avoids browser spin buttons on all engines */}
      <input
        type="text"
        inputMode="numeric"
        value={raw !== null ? raw : amount}
        onChange={(e) => {
          setRaw(e.target.value)
          const v = parseInt(e.target.value, 10)
          if (!isNaN(v)) setAmount(clamp(v))
        }}
        onBlur={commitRaw}
        style={{
          display: 'block',
          width: '100%',
          textAlign: 'center',
          fontFamily: T.mono,
          fontSize: 22,
          fontWeight: 500,
          color: T.textPurple,
          background: T.bgPurple,
          border: `1px solid ${T.border}`,
          borderRadius: 10,
          padding: '6px 0',
          marginBottom: 10,
          outline: 'none',
          boxSizing: 'border-box',
        } as React.CSSProperties}
      />

      {/* Confirm / Cancel */}
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          onClick={onCancel}
          style={{
            flex: 1,
            height: 44,
            borderRadius: 10,
            border: `1px solid ${T.border}`,
            background: 'transparent',
            color: T.textMuted,
            fontSize: 14,
            fontFamily: T.ui,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Cancel
        </button>
        <button
          onClick={() => {
            // ponytail: resolve synchronously to avoid stale closure from async setAmount
            const finalAmt = resolveAmount()
            setRaw(null)
            setAmount(finalAmt)
            onConfirm(finalAmt - myBet)
          }}
          style={{
            flex: 2,
            height: 44,
            borderRadius: 10,
            border: 'none',
            background: T.purple,
            color: T.textPrimary,
            fontSize: 14,
            fontFamily: T.ui,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {legalAction.action === 'raise' ? 'Raise to' : 'Bet'} {resolveAmount().toLocaleString()}
        </button>
      </div>
    </motion.div>
  )
}

export function ActionBar({ view, wsStatus, onAction, onExitAfterBust, onBack, seq, actionResultVersion = 0 }: ActionBarProps) {
  const [expandedAction, setExpandedAction] = useState<ActionType | null>(null)
  const [pending, setPending] = useState(false)
  const [foldPrimed, setFoldPrimed] = useState(false)
  const foldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Clear pending when server delivers new state
  useEffect(() => { setPending(false) }, [seq, actionResultVersion])

  // Reset fold guard when turn changes
  useEffect(() => {
    setFoldPrimed(false)
    if (foldTimerRef.current) clearTimeout(foldTimerRef.current)
  }, [view.actingUserId])

  useEffect(() => () => {
    if (foldTimerRef.current) clearTimeout(foldTimerRef.current)
  }, [])

  const handleAction = (action: ActionType, amount?: number) => {
    setPending(true)
    setExpandedAction(null)
    if (!onAction(action, amount)) setPending(false)
  }

  // Folding when checking is free is almost always a slip: ask once. Facing a
  // bet, Fold is one tap like every other action.
  const canCheck = view.legalActions.some((la) => la.action === 'check')
  const handleFoldClick = () => {
    if (!canCheck) {
      handleAction('fold')
    } else if (!foldPrimed) {
      // First tap: arm the guard, auto-reset after 1.5s
      setFoldPrimed(true)
      foldTimerRef.current = setTimeout(() => setFoldPrimed(false), 1500)
    } else {
      // Second tap: fire
      if (foldTimerRef.current) clearTimeout(foldTimerRef.current)
      setFoldPrimed(false)
      handleAction('fold')
    }
  }

  const isMyTurn = view.actingUserId === view.myUserId
  const isConnected = wsStatus === 'connected'
  const me = view.players.find(p => p.userId === view.myUserId)
  // The engine marks the winner eliminated too; they're about to see the result screen.
  const myStatus = me?.status === 'eliminated' && me.finishPlace === 1 ? 'won' : me?.status
  const pot = view.potTotal
  // All-in lives in the bet/raise panel. When a short stack can't make a
  // minimum raise there's no panel, so all-in gets its own button.
  // When calling already puts the player all-in, Call says it all.
  const canSize = view.legalActions.some((la) => la.action === 'bet' || la.action === 'raise')
  const callAmount = view.legalActions.find((la) => la.action === 'call')?.minAmount ?? 0
  const buttons = view.legalActions.filter((la) => la.action !== 'allin' || (!canSize && (la.minAmount ?? 0) > callAmount))

  // A busted player can leave immediately, even if the socket has since dropped.
  if (myStatus === 'eliminated') {
    return (
      <div data-testid="action-bar" style={{ borderTop: `1px solid ${T.borderRow}` }}>
        <div style={{ display: 'flex', gap: 8, padding: '10px 12px', justifyContent: 'center' }}>
          <button
            onClick={onExitAfterBust}
            style={{ flex: 1, minHeight: 48, borderRadius: 12, border: `1px solid ${T.borderStrong}`, background: T.bgPurple, color: T.textPrimary, fontSize: 14, fontFamily: T.ui, fontWeight: 700, cursor: 'pointer' }}
          >
            Back to lobby
          </button>
        </div>
      </div>
    )
  }

  // The game is over and I won: the result screen is on its way.
  if (myStatus === 'won') return null

  // Disconnected state
  if (!isConnected) {
    return (
      <div
        data-testid="action-bar-disconnected"
        style={{
          height: '100%',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          borderTop: `1px solid ${T.borderRow}`,
        }}
      >
        <span
          style={{
            color: T.textDim,
            fontSize: 13,
            fontFamily: T.ui,
            fontWeight: 700,
          }}
        >
          Reconnecting…
        </span>
      </div>
    )
  }

  // Missed too many turns: one button to come back.
  if (view.sittingOut && onBack) {
    return (
      <div data-testid="action-bar" style={{ height: '100%', display: 'flex', alignItems: 'center', padding: '0 12px', borderTop: `1px solid ${T.borderRow}` }}>
        <button
          data-testid="im-back"
          onClick={onBack}
          style={{ flex: 1, minHeight: 48, borderRadius: 12, border: 'none', background: T.purple, color: T.textPrimary, fontSize: 14, fontFamily: T.ui, fontWeight: 700, cursor: 'pointer' }}
        >
          I'm back
        </button>
      </div>
    )
  }

  // Keep the bar's height so the table doesn't jump between turns.
  if (myStatus === 'folded' || !isMyTurn) {
    return null
  }

  // Main action bar
  return (
    <div data-testid="action-bar" style={{ position: 'relative', borderTop: `1px solid ${T.borderRow}` }}>
      <AnimatePresence>
        {expandedAction && (
          <SliderPanel
            key="slider"
            legalAction={view.legalActions.find((a) => a.action === expandedAction)!}
            myBet={me?.currentBet ?? 0}
            currentBet={view.currentBet}
            callAmount={callAmount}
            potTotal={pot}
            onConfirm={(amount) => handleAction(expandedAction, amount)}
            onCancel={() => setExpandedAction(null)}
          />
        )}
      </AnimatePresence>
      <div
        style={{
          display: 'flex',
          gap: 8,
          padding: '10px 12px',
          justifyContent: 'center',
        }}
      >
        {pending ? (
          <div
            style={{
              flex: 1,
              minHeight: 48,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: T.textDim,
              fontFamily: T.ui,
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            Action sent…
          </div>
        ) : buttons.map((la) => {
          const { action, minAmount } = la
          const isFold = action === 'fold'
          const label = isFold
            ? (foldPrimed ? 'Confirm?' : 'Fold')
            : actionLabel(action, minAmount)
          const style = isFold
            ? (foldPrimed
                ? { bg: '#7f1d1d', color: T.textRed }  // primed: darker red, warning text
                : actionStyle(action))
            : actionStyle(action)

          return (
            <button
              key={action}
              data-testid={`action-${action}`}
              onClick={() => {
                if (isFold) {
                  handleFoldClick()
                } else if (action === 'bet' || action === 'raise') {
                  setExpandedAction(expandedAction === action ? null : action)
                } else {
                  handleAction(action, minAmount)
                }
              }}
              style={{
                flex: 1,
                minHeight: 48,
                borderRadius: 12,
                border: foldPrimed && isFold ? `1px solid ${T.borderRed}` : 'none',
                background: style.bg,
                color: style.color,
                fontSize: 14,
                fontFamily: T.ui,
                fontWeight: 700,
                cursor: 'pointer',
                transition: 'background 0.15s, color 0.15s',
              }}
            >
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function actionLabel(action: ActionType, minAmount?: number): string {
  switch (action) {
    case 'fold': return 'Fold'
    case 'check': return 'Check'
    case 'call': return `Call ${minAmount?.toLocaleString() ?? ''}`
    case 'bet': return 'Bet'
    case 'raise': return 'Raise'
    case 'allin': return `All In ${minAmount?.toLocaleString() ?? ''}`
  }
}

function actionStyle(action: ActionType): { bg: string; color: string } {
  switch (action) {
    case 'fold': return { bg: T.red, color: T.textPrimary }
    case 'check':
    case 'call': return { bg: T.green, color: T.textPrimary }
    case 'bet':
    case 'raise': return { bg: T.purple, color: T.textPrimary }
    case 'allin': return { bg: T.amber, color: '#000' }
  }
}
