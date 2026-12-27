import { useState, useEffect, useLayoutEffect, useCallback } from 'react'
import type { ActionType, ClientView, LegalAction, WsStatus } from '../../types.js'
import './table3d.css'

interface ActionBarProps {
  view: ClientView
  wsStatus: WsStatus
  onAction: (action: ActionType, amount?: number) => boolean
  onExitAfterBust?: () => void
  onBack?: () => void
  seq: number
  actionResultVersion?: number
  /** What the open confirmation would send, so the table can show the chips. */
  onPreview?: (preview: { action: ActionType; amount: number } | null) => void
  /** The player confirmed a sized action and it went out. */
  onCommit?: () => void
}

type PreAction = 'fold' | 'check' | 'call'
interface QueuedAction {
  action: PreAction
  scope: string
  price: number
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
    // A preset that takes the whole stack must say so, not hide All In behind "½ Pot".
    if (c.value === max) c.label = 'All In'
    if (seen.has(c.value)) continue
    seen.add(c.value)
    out.push(c)
  }
  return out
}

export function ActionBar({ view, wsStatus, onAction, onExitAfterBust, onBack, seq, actionResultVersion = 0, onPreview, onCommit }: ActionBarProps) {
  const [expandedAction, setExpandedAction] = useState<ActionType | null>(null)
  const [amount, setAmount] = useState(0)
  const [raw, setRaw] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const [queued, setQueued] = useState<QueuedAction | null>(null)

  useLayoutEffect(() => { setPending(false) }, [seq, actionResultVersion])

  useEffect(() => {
    setExpandedAction(null)
    setRaw(null)
  }, [view.actingUserId])

  const handleAction = useCallback((action: ActionType, amt?: number) => {
    setPending(true)
    setExpandedAction(null)
    setRaw(null)
    const sent = onAction(action, amt)
    if (!sent) setPending(false)
    return sent
  }, [onAction])

  const open = !pending && view.actingUserId === view.myUserId && wsStatus === 'connected' && expandedAction
    ? view.legalActions.find((a) => a.action === expandedAction)
    : undefined
  const typed = raw !== null ? parseInt(raw, 10) : amount
  const openAmount = open
    ? Math.min(open.maxAmount ?? open.minAmount ?? 0, Math.max(open.minAmount ?? 0, Number.isNaN(typed) ? 0 : typed))
    : 0
  const openName = open?.action
  useEffect(() => {
    onPreview?.(openName ? { action: openName, amount: openAmount } : null)
  }, [openName, openAmount, onPreview])
  // The bar can leave the table (end-game vote): take the staged chips with it.
  useEffect(() => () => onPreview?.(null), [onPreview])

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

  const scope = JSON.stringify([view.sngId, view.myUserId, view.handNumber, view.street])
  const eligible = isConnected && view.status === 'running' && myStatus === 'active' &&
    !view.sittingOut && !!view.actingUserId && view.transitionEndsAt == null &&
    view.street !== 'finished' && view.street !== 'showdown'
  const price = view.currentBet - (me?.currentBet ?? 0)
  useLayoutEffect(() => {
    if (!queued) return
    if (!eligible || queued.scope !== scope || (queued.action !== 'fold' && queued.price !== price)) {
      setQueued(null)
      return
    }
    if (!isMyTurn) return
    setQueued(null)
    const legal = view.legalActions.find(a => a.action === queued.action)
    if (!pending && legal && (legal.action !== 'call' || legal.minAmount === queued.price) &&
      (view.actingDeadline == null || view.actingDeadline > Date.now())) {
      handleAction(legal.action, legal.minAmount)
    }
  }, [queued, eligible, scope, price, isMyTurn, view.legalActions, view.actingDeadline, pending, handleAction])

  const homeRow = (tone: string, glyph: keyof typeof GLYPHS, label: string, onClick?: () => void, testId?: string) => (
    <div data-testid="action-bar" className="t3-rows">
      <button type="button" className={`t3-row ${tone}`} data-testid={testId} onClick={onClick}>
        <Glyph action={glyph} />
        <span>{label}</span>
      </button>
    </div>
  )

  if (myStatus === 'eliminated') return homeRow('', 'back', 'Back to lobby', onExitAfterBust)
  if (myStatus === 'won') return homeRow('t3-allin', 'allin', 'Back to lobby', onExitAfterBust)

  if (!isConnected) {
    return (
      <div data-testid="action-bar-disconnected" className="t3-rows">
        <div className="t3-row t3-wait">Reconnecting…</div>
      </div>
    )
  }

  if (view.sittingOut && onBack) return homeRow('t3-call', 'ok', "I'm back", onBack, 'im-back')

  if (!isMyTurn && eligible && me) {
    const choices: PreAction[] = ['fold']
    if (price === 0) choices.push('check')
    else if (price > 0 && price < me.stack) choices.push('call')
    return (
      <div className="t3-rows t3-preactions" data-testid="pre-action-bar">
        <span className="t3-preaction-label">On your next turn</span>
        <div className="t3-seg" role="group" aria-label="On your next turn">
          {choices.map(action => (
            <button type="button" key={action} aria-pressed={queued?.action === action}
              onClick={() => setQueued(queued?.action === action ? null : { action, scope, price })}>
              {actionLabel(action, price)}
            </button>
          ))}
        </div>
      </div>
    )
  }
  if (myStatus === 'folded' || !isMyTurn) return null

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

  const sized = expandedLegal?.action === 'bet' || expandedLegal?.action === 'raise'
  const cancel = () => { setExpandedAction(null); setRaw(null) }
  const confirm = () => {
    if (!expandedLegal) return
    const finalAmt = resolveAmount()
    setAmount(finalAmt)
    if (handleAction(expandedLegal.action, finalAmt)) onCommit?.()
  }
  const back = (
    <button type="button" className="t3-back" aria-label="Cancel" onClick={cancel}>
      <Glyph action="back" />
    </button>
  )
  return (
    <div data-testid="action-bar" className="t3-rows">
      {pending ? (
        <div className="t3-row t3-wait">Action sent…</div>
      ) : expandedLegal ? (
        <>
          {sized && (
            <div className="t3-seg" role="group" aria-label="Quick amounts">
              {presets.map(({ label, value }) => (
                <button key={label} type="button" aria-pressed={clamp(amount) === value && raw === null} onClick={() => { setRaw(null); setAmount(value) }}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="t3-fine">
            {back}
            {sized ? (
              <>
                <input
                  className="poker-slider"
                  type="range"
                  aria-label="Amount"
                  min={min}
                  max={max}
                  value={clamp(amount)}
                  onChange={(e) => { setRaw(null); setAmount(Number(e.target.value)) }}
                />
                <input
                  className="t3-number"
                  type="text"
                  inputMode="numeric"
                  aria-label="Bet amount"
                  value={raw !== null ? raw : clamp(amount)}
                  onChange={(e) => {
                    setRaw(e.target.value)
                    const value = parseInt(e.target.value, 10)
                    if (!isNaN(value)) setAmount(clamp(value))
                  }}
                  onBlur={commitRaw}
                />
              </>
            ) : <span className="t3-to">{expandedLegal.action === 'allin' ? 'All in' : 'Call'}</span>}
          </div>
          <button type="button" className={`t3-row t3-go t3-${expandedLegal.action}`} onClick={confirm}>
            <Glyph action="ok" />
            <span>{confirmVerb(expandedLegal.action, resolveAmount() === max)} {resolveAmount().toLocaleString()}</span>
          </button>
        </>
      ) : buttons.map((la) => (
        <button
          key={la.action}
          type="button"
          className={`t3-row t3-${la.action}`}
          data-testid={`action-${la.action}`}
          onClick={() => {
            if (la.action === 'bet' || la.action === 'raise') openSizer(la)
            else handleAction(la.action, la.minAmount)
          }}
        >
          <Glyph action={la.action} />
          <span>{actionLabel(la.action, la.minAmount)}</span>
        </button>
      ))}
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

/** Amounts are chips to add, so the maximum is always the whole stack. */
function confirmVerb(action: ActionType, allChips: boolean): string {
  if (allChips || action === 'allin') return 'All in'
  return action === 'raise' ? 'Raise by' : action === 'bet' ? 'Bet' : 'Call'
}

const GLYPHS: Record<ActionType | 'ok' | 'back', string> = {
  fold: 'M6 6l12 12M18 6 6 18',
  check: 'M4 12.5 9.5 18 20 6.5',
  call: 'M4 12h14m-6-6 6 6-6 6',
  bet: 'M12 20V5m-6 6 6-6 6 6',
  raise: 'M6 13l6-6 6 6M6 19l6-6 6 6',
  allin: 'M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6-4.5-4.1 6-.7z',
  ok: 'M4 12.5 9.5 18 20 6.5',
  back: 'M15 5l-7 7 7 7',
}

function Glyph({ action }: { action: ActionType | 'ok' | 'back' }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={GLYPHS[action]} />
    </svg>
  )
}
