import { useState, useEffect } from 'react'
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

interface Preset { label: string; value: number }

/** Deduplicate presets by resolved chip amount so preflop never repeats 3× identical values. */
function buildPresets(min: number, max: number, potTotal: number): Preset[] {
  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  const candidates: Preset[] = [
    { label: 'Min', value: min },
    { label: '½ Pot', value: clamp(Math.floor(potTotal / 2)) },
    { label: 'Pot', value: clamp(potTotal) },
    { label: 'All In', value: max },
  ]
  const seen = new Set<number>()
  const out: Preset[] = []
  for (const c of candidates) {
    if (seen.has(c.value)) continue
    seen.add(c.value)
    out.push(c)
  }
  return out
}

export function ActionBar({ view, wsStatus, onAction, onExitAfterBust, onBack, seq, actionResultVersion = 0 }: ActionBarProps) {
  const [expandedAction, setExpandedAction] = useState<ActionType | null>(null)
  const [amount, setAmount] = useState(0)
  const [raw, setRaw] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => { setPending(false) }, [seq, actionResultVersion])

  useEffect(() => {
    setExpandedAction(null)
    setRaw(null)
  }, [view.actingUserId])

  const handleAction = (action: ActionType, amt?: number) => {
    setPending(true)
    setExpandedAction(null)
    setRaw(null)
    if (!onAction(action, amt)) setPending(false)
  }

  const openSizer = (la: LegalAction) => {
    setAmount(la.minAmount ?? 0)
    setRaw(null)
    setExpandedAction(la.action)
  }

  const isMyTurn = view.actingUserId === view.myUserId
  const isConnected = wsStatus === 'connected'
  const me = view.players.find(p => p.userId === view.myUserId)
  const myStatus = me?.status === 'eliminated' && me.finishPlace === 1 ? 'won' : me?.status
  const pot = view.potTotal
  const canSize = view.legalActions.some((la) => la.action === 'bet' || la.action === 'raise')
  const callAmount = view.legalActions.find((la) => la.action === 'call')?.minAmount ?? 0
  const buttons = view.legalActions.filter((la) => la.action !== 'allin' || (!canSize && (la.minAmount ?? 0) > callAmount))

  if (myStatus === 'eliminated') {
    return (
      <div data-testid="action-bar" style={{ display: 'flex', gap: 8, padding: '11px 12px', justifyContent: 'center' }}>
        <button
          className="tactile-btn"
          onClick={onExitAfterBust}
          style={{
            flex: 1,
            minHeight: 48,
            borderRadius: 12,
            border: 'none',
            borderBottom: `3px solid ${T.redEdge}`,
            background: `linear-gradient(180deg, #c43d38 0%, ${T.red} 100%)`,
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18), 0 4px 14px rgba(0,0,0,0.40)',
            color: T.textPrimary,
            fontSize: 14,
            fontFamily: T.sans,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Back to lobby
        </button>
      </div>
    )
  }

  if (myStatus === 'won') {
    return (
      <div data-testid="action-bar" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px 12px' }}>
        <div style={{
          textAlign: 'center',
          fontFamily: T.syne,
          fontSize: 13,
          fontWeight: 800,
          color: T.textPurple,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        }}>
          You won 🏆
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="tactile-btn"
            onClick={onExitAfterBust}
            style={{
              flex: 1,
              minHeight: 44,
              borderRadius: 12,
              border: 'none',
              borderBottom: `3px solid ${T.purpleEdge}`,
              background: `linear-gradient(180deg, #f5d030 0%, ${T.purple} 100%)`,
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35), 0 4px 14px rgba(0,0,0,0.40)',
              color: '#1a0800',
              fontSize: 14,
              fontFamily: T.sans,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Back to lobby
          </button>
        </div>
      </div>
    )
  }

  if (!isConnected) {
    return (
      <div
        data-testid="action-bar-disconnected"
        style={{
          minHeight: 70,
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        <span style={{ color: T.textMuted, fontSize: 13, fontFamily: T.sans, fontWeight: 600 }}>
          Reconnecting...
        </span>
      </div>
    )
  }

  if (view.sittingOut && onBack) {
    return (
      <div data-testid="action-bar" style={{ display: 'flex', alignItems: 'center', padding: '11px 12px' }}>
        <button
          className="tactile-btn"
          data-testid="im-back"
          onClick={onBack}
          style={{
            flex: 1,
            minHeight: 48,
            borderRadius: 12,
            borderTop: 'none',
            borderLeft: 'none',
            borderRight: 'none',
            borderBottom: `3px solid ${T.purpleEdge}`,
            background: `linear-gradient(180deg, #c4b5fd 0%, ${T.purple} 100%)`,
            color: '#0a0b1a',
            fontSize: 14,
            fontFamily: T.sans,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          I'm back
        </button>
      </div>
    )
  }

  if (myStatus === 'folded' || !isMyTurn) {
    return null
  }

  const expandedLegal = !pending && expandedAction
    ? view.legalActions.find((a) => a.action === expandedAction)
    : undefined

  const min = expandedLegal?.minAmount ?? 0
  const max = expandedLegal?.maxAmount ?? min
  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  const resolveAmount = () =>
    raw !== null ? (isNaN(parseInt(raw, 10)) ? min : clamp(parseInt(raw, 10))) : clamp(amount)
  const commitRaw = () => {
    if (raw !== null) {
      setAmount(resolveAmount())
      setRaw(null)
    }
  }
  const presets = expandedLegal ? buildPresets(min, max, pot) : []

  return (
    <div data-testid="action-bar" style={{ position: 'relative' }}>
      {/* Compact floating sizing strip (~84px) above the bar so hero's cards stay readable */}
      <AnimatePresence>
        {expandedLegal && (
          <motion.div
            key="slider-strip"
            initial={{ y: 12, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 12, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 36 }}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: '100%',
              zIndex: 55,
              padding: '9px 12px',
              background: T.modalBg,
              backdropFilter: 'blur(12px)',
              borderRadius: '16px 16px 0 0',
              borderTop: `1px solid ${T.borderStrong}`,
              boxShadow: '0 -8px 26px rgba(0, 0, 0, 0.58)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {/* Context strip: pot, stack, to-call — the three numbers a raise decision requires */}
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', paddingBottom: 2 }}>
              {[
                { label: 'Pot', value: pot },
                { label: 'Stack', value: me?.stack ?? 0 },
                ...(callAmount > 0 ? [{ label: 'To call', value: callAmount }] : []),
              ].map(({ label, value }) => (
                <span key={label} style={{ fontFamily: T.sans, fontSize: 11, color: T.textMuted }}>
                  {label}{' '}
                  <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', color: T.textSecondary, fontWeight: 600 }}>
                    {value.toLocaleString()}
                  </span>
                </span>
              ))}
            </div>

            {/* Deduplicated single-line preset pills */}
            <div style={{ display: 'flex', gap: 6 }}>
              {presets.map(({ label, value }) => {
                const active = clamp(amount) === value && raw === null
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => { setRaw(null); setAmount(value) }}
                    style={{
                      flex: 1,
                      minHeight: 34,
                      padding: '0 8px',
                      borderRadius: 10,
                      border: active ? `1px solid ${T.borderStrong}` : `1px solid ${T.border}`,
                      background: active ? T.bgPurple : T.rowBg,
                      color: T.textPrimary,
                      fontSize: 12,
                      fontFamily: T.sans,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      WebkitTapHighlightColor: 'transparent',
                    }}
                  >
                    <span>{label}</span>
                    <span style={{ fontFamily: T.mono, fontVariantNumeric: 'tabular-nums', fontSize: 11, color: active ? T.textAmberBright : T.textMuted }}>
                      {value.toLocaleString()}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* Tactile slider + inline editable mono readout */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                className="poker-slider"
                type="range"
                min={min}
                max={max}
                value={clamp(amount)}
                onChange={(e) => { setRaw(null); setAmount(Number(e.target.value)) }}
                style={{ flex: 1 }}
              />
              <input
                type="text"
                inputMode="numeric"
                aria-label="Bet amount"
                value={raw !== null ? raw : clamp(amount)}
                onChange={(e) => {
                  setRaw(e.target.value)
                  const v = parseInt(e.target.value, 10)
                  if (!isNaN(v)) setAmount(clamp(v))
                }}
                onBlur={commitRaw}
                style={{
                  width: 84,
                  flexShrink: 0,
                  textAlign: 'center',
                  fontFamily: T.mono,
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 15,
                  fontWeight: 600,
                  color: T.textAmberBright,
                  background: T.inputBg,
                  border: `1px solid ${T.borderStrong}`,
                  borderRadius: 10,
                  padding: '6px 4px',
                  outline: 'none',
                }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bottom button row: switches in-place between main actions and Cancel/Confirm */}
      <div style={{ display: 'flex', gap: 8, padding: '11px 12px', justifyContent: 'center' }}>
        {pending ? (
          <div style={{
            flex: 1,
            minHeight: 48,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: T.textMuted,
            fontFamily: T.sans,
            fontSize: 13,
            fontWeight: 600,
          }}>
            Action sent…
          </div>
        ) : expandedLegal ? (
          <>
            <button
              className="tactile-btn"
              type="button"
              onClick={() => { setExpandedAction(null); setRaw(null) }}
              style={{
                flex: 1,
                minHeight: 48,
                borderRadius: 12,
                borderTop: `1px solid ${T.border}`,
                borderLeft: `1px solid ${T.border}`,
                borderRight: `1px solid ${T.border}`,
                borderBottom: `1px solid ${T.border}`,
                background: T.rowBg,
                color: T.textSecondary,
                fontSize: 14,
                fontFamily: T.sans,
                fontWeight: 700,
                cursor: 'pointer',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              Cancel
            </button>
            <button
              className="tactile-btn"
              type="button"
              onClick={() => {
                const finalAmt = resolveAmount()
                setRaw(null)
                setAmount(finalAmt)
                handleAction(expandedLegal.action, finalAmt)
              }}
              style={{
                flex: 2,
                minHeight: 48,
                borderRadius: 12,
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                borderBottom: `3px solid ${T.amberEdge}`,
                background: `linear-gradient(180deg, #f0c75e 0%, ${T.amber} 100%)`,
                boxShadow: `inset 0 1px 0 rgba(255,255,255,0.35), 0 4px 14px rgba(0, 0, 0, 0.36)`,
                color: T.amberText,
                fontSize: 14,
                fontFamily: T.sans,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                cursor: 'pointer',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {expandedLegal.action === 'raise' ? 'Raise by' : 'Bet'} {resolveAmount().toLocaleString()}
            </button>
          </>
        ) : buttons.map((la) => {
          const { action, minAmount } = la
          const st = actionStyle(action)

          const label = actionLabel(action, minAmount)

          return (
            <button
              className="tactile-btn"
              key={action}
              data-testid={`action-${action}`}
              onClick={() => {
                if (action === 'bet' || action === 'raise') {
                  openSizer(la)
                } else {
                  handleAction(action, minAmount)
                }
              }}
              style={{
                flex: 1,
                minHeight: 48,
                borderRadius: 12,
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                borderBottom: `3px solid ${st.edge}`,
                background: st.bg,
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22), 0 4px 12px rgba(0,0,0,0.35)',
                color: st.color,
                fontSize: 'var(--action-btn-fs, 14px)',
                fontFamily: T.sans,
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 700,
                cursor: 'pointer',
                WebkitTapHighlightColor: 'transparent',
                overflow: 'hidden',
                whiteSpace: 'nowrap',
                textOverflow: 'ellipsis',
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

function actionStyle(action: ActionType): { bg: string; edge: string; color: string } {
  switch (action) {
    case 'fold':
      return { bg: `linear-gradient(180deg, #c43d38 0%, ${T.red} 100%)`, edge: T.redEdge, color: T.textPrimary }
    case 'check':
    case 'call':
      return { bg: `linear-gradient(180deg, #30c868 0%, ${T.green} 100%)`, edge: T.greenEdge, color: T.textPrimary }
    case 'bet':
    case 'raise':
      return { bg: `linear-gradient(180deg, #ff9848 0%, ${T.amber} 100%)`, edge: T.amberEdge, color: T.amberText }
    case 'allin':
      return { bg: `linear-gradient(180deg, #f5d030 0%, ${T.purple} 100%)`, edge: T.purpleEdge, color: '#1a0800' }
  }
}
