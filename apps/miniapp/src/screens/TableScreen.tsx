import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { TableSound } from '../lib/tableSound.js'
import { pokerSound } from '../lib/sound.js'
import { SocketManager } from '../lib/socket.js'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { getWsUrl } from '../lib/network.js'
import { Table } from '../components/table/Table.js'
import { T } from '../lib/tokens.js'
import type { ActionType, ServerMsg, WsEvent } from '../types.js'
import { ordinal } from '../lib/atoms.js'

const REJECTED_FRIENDLY: Record<string, string> = {
  not_your_turn: 'Not your turn.',
  action_not_legal: 'That action isn\'t available right now.',
  insufficient_chips: 'Not enough chips for that action.',
  amount_too_low: 'Amount is below the minimum.',
  amount_too_high: 'Amount exceeds your stack.',
  hand_not_started: 'The hand hasn\'t started yet.',
  game_not_running: 'The game is not running.',
}

const ACTION_VERB: Record<string, string> = {
  fold: 'folds', check: 'checks', call: 'calls',
  bet: 'bets', raise: 'raises', allin: 'goes all-in',
}
const STREET_LABEL: Record<string, string> = {
  flop: '── Flop ──', turn: '── Turn ──', river: '── River ──', showdown: '── Showdown ──',
}

function appendLogEntry(e: WsEvent, nameMap: Record<string, string>, add: (s: string) => void) {
  const name = (uid: string) => nameMap[uid] ?? uid.slice(0, 8)

  if (e.type === 'hand_start') {
    add(`── Hand #${e.payload.handNumber as number} ──`)
  } else if (e.type === 'blinds_posted') {
    const sb = e.payload.sb as { userId: string; amount: number }
    const bb = e.payload.bb as { userId: string; amount: number }
    add(`${name(sb.userId)} posts SB ${sb.amount.toLocaleString()}`)
    add(`${name(bb.userId)} posts BB ${bb.amount.toLocaleString()}`)
  } else if (e.type === 'action' && e.userId) {
    const action = e.payload.action as string
    const amount = e.payload.amount as number | undefined
    const verb = ACTION_VERB[action] ?? action
    add(`${name(e.userId)} ${verb}${amount != null ? ` ${amount.toLocaleString()}` : ''}`)
  } else if (e.type === 'street_start') {
    const label = STREET_LABEL[e.payload.street as string]
    if (label) add(label)
  } else if (e.type === 'pot_awarded' && e.userId) {
    const amount = e.payload.amount as number
    const handName = e.payload.handName as string | undefined
    const reason = e.payload.reason as string | undefined
    const outcome = handName
      ? ` with ${handName}`
      : reason === 'all_other_players_folded'
        ? ', others folded'
        : ''
    add(`${name(e.userId)} wins ${amount.toLocaleString()}${outcome}`)
  } else if (e.type === 'player_eliminated' && e.userId) {
    const place = e.payload.finishPlace as number
    add(`${name(e.userId)} out in ${ordinal(place)}`)
  }
}

// ponytail: WS URL is now runtime-dynamic via network switcher
const WS_URL = () => getWsUrl()

export function TableScreen() {
  const token = useStore((s) => s.token)!
  const tableId = useStore((s) => s.tableId)!
  const sound = useMemo(() => new TableSound(), [tableId])
  const view = useStore((s) => s.view)
  const lastSeq = useStore((s) => s.lastSeq)
  const wsStatus = useStore((s) => s.wsStatus)
  const showdownActive = useStore((s) => s.showdownActive)

  const replaceView = useStore((s) => s.replaceView)
  const setWsStatus = useStore((s) => s.setWsStatus)
  const acknowledgeAction = useStore((s) => s.acknowledgeAction)
  const showToast = useStore((s) => s.showToast)
  const setScreen = useStore((s) => s.setScreen)
  const clearTable = useStore((s) => s.clearTable)
  const addHandAward = useStore((s) => s.addHandAward)
  const setShowdownActive = useStore((s) => s.setShowdownActive)
  const addLogEntry = useStore((s) => s.addLogEntry)
  const setVoteEnd = useStore((s) => s.setVoteEnd)
  const setNameMapStore = useStore((s) => s.setNameMap)
  const setPhotoMapStore = useStore((s) => s.setPhotoMap)

  const [nameMap, setNameMap] = useState<Record<string, string>>(() => useStore.getState().nameMap)
  const [photoMap, setPhotoMap] = useState<Record<string, string | null>>({})
  const socketRef = useRef<SocketManager | null>(null)
  const lastSeqRef = useRef(lastSeq)
  // Refs so handleMessage closure always sees latest values without socket reconnect
  const nameMapRef = useRef(nameMap)
  const currentHandNumberRef = useRef<number>(0)
  const missingTableSinceRef = useRef<number | null>(null)

  useEffect(() => { nameMapRef.current = nameMap }, [nameMap])

  useEffect(() => {
    lastSeqRef.current = lastSeq
  }, [lastSeq])

  const handleMessage = useCallback(
    (raw: unknown) => {
      const msg = raw as (ServerMsg | { type: 'ready'; names?: Record<string, string> }) & { type: string }

      if (msg.type === 'state') {
        missingTableSinceRef.current = null
        const sm = msg as Extract<ServerMsg, { type: 'state' }>
        if (sm.tableId !== tableId) return
        sound.snapshot(sm.view, sm.seq)
        currentHandNumberRef.current = sm.view.handNumber
        replaceView(sm.view, sm.seq)
      } else if (msg.type === 'event') {
        const em = msg as Extract<ServerMsg, { type: 'event' }>
        if (em.tableId !== tableId) return
        sound.event(em.event)
        appendLogEntry(em.event, nameMapRef.current, addLogEntry)
        if (em.event.type === 'hand_start') {
          currentHandNumberRef.current = em.event.payload.handNumber as number
        }
        if (em.event.type === 'pot_awarded' && em.event.userId) {
          addHandAward(
            em.event.userId,
            em.event.payload.amount as number,
            currentHandNumberRef.current,
            em.event.payload.handName as string | undefined,
            em.event.payload.reason as string | undefined,
          )
          setShowdownActive(true)
        }
      } else if (msg.type === 'rejected') {
        acknowledgeAction()
        pokerSound.play('rejected', 'table')
        const rawReason = (msg as { reason: string }).reason ?? ''
        showToast(REJECTED_FRIENDLY[rawReason] ?? (rawReason || 'Action rejected'))
      } else if (msg.type === 'ready') {
        const rm = msg as unknown as { tables: string[]; names?: Record<string, { firstName: string | null; username: string | null; displayName?: string | null; photoUrl?: string | null; customPhoto?: string | null }> }
        if (rm.names) {
          const flat: Record<string, string> = {}
          const photos: Record<string, string | null> = {}
          for (const [id, u] of Object.entries(rm.names)) {
            flat[id] = u.displayName ?? u.username ?? u.firstName ?? id.slice(0, 8)
            photos[id] = u.customPhoto ?? u.photoUrl ?? null
          }
          // Events can follow `ready` before React renders: the log needs the names now.
          nameMapRef.current = flat
          setNameMap(flat)
          setNameMapStore(flat)
          setPhotoMap(photos)
          setPhotoMapStore(photos)
        }
        // A game becomes `running` just before the gateway creates its
        // room. Do not leave this screen when that narrow startup window makes
        // the initial ready list empty: the gateway subscribes this socket as
        // soon as the room exists and sends the state snapshot.
        if (!rm.tables.includes(tableId)) {
          const since = missingTableSinceRef.current ?? Date.now()
          missingTableSinceRef.current = since
          if (Date.now() - since >= 5_000) {
            clearTable()
            showToast('Table closed')
            setScreen('lobby')
          } else {
            showToast('Starting…')
            setTimeout(() => {
              if (missingTableSinceRef.current === since) {
                clearTable()
                showToast('Table closed')
                setScreen('lobby')
              }
            }, 5_000)
          }
        }
      } else if (msg.type === 'vote_end_proposed' && (msg as any).tableId === tableId) {
        const vm = msg as Extract<ServerMsg, { type: 'vote_end_proposed' }>
        setVoteEnd({ proposerId: vm.proposerId, payoutPreview: vm.payoutPreview })
      } else if (msg.type === 'vote_end_resolved' && (msg as any).tableId === tableId) {
        const resolved = msg as Extract<ServerMsg, { type: 'vote_end_resolved' }>
        setVoteEnd(null)
        if (!resolved.accepted) showToast('Vote to end declined')
      } else if (msg.type === 'finished' && (msg as any).tableId === tableId) {
        // Early end or natural finish: navigate to result
        setScreen('result', { tableId })
      } else if (msg.type === 'cancelled' && msg.tableId === tableId) {
        clearTable()
        showToast('Game cancelled. Buy-ins refunded.')
        setScreen('lobby')
      } else if (msg.type === 'room_unavailable') {
        clearTable()
        showToast('Table is recovering. Try again shortly.')
        setScreen('lobby')
      }
    },
    [replaceView, showToast, acknowledgeAction, addHandAward, setShowdownActive, addLogEntry, setVoteEnd, setPhotoMapStore, setNameMapStore, clearTable, setScreen, tableId, sound],
  )

  useEffect(() => {
    const socket = new SocketManager(
      WS_URL(),
      token,
      handleMessage,
      (status) => {
        if (status !== 'connected') sound.reconnect()
        setWsStatus(status)
      },
    )
    socketRef.current = socket
    window.addEventListener('poker-audio-ready', sound.refreshTurn)
    document.addEventListener('visibilitychange', sound.refreshTurn)
    return () => {
      socket.destroy()
      sound.reconnect()
      window.removeEventListener('poker-audio-ready', sound.refreshTurn)
      document.removeEventListener('visibilitychange', sound.refreshTurn)
    }
  }, [token, tableId, handleMessage, setWsStatus, sound])

  // Never leave a player trapped on a dead reconnect. A healthy room sends a
  // full state snapshot immediately after socket authentication.
  useEffect(() => {
    if (view) return
    const id = setTimeout(() => {
      clearTable()
      showToast('Couldn’t reconnect')
      setScreen('lobby')
    }, 10_000)
    return () => clearTimeout(id)
  }, [view, clearTable, showToast, setScreen])

  // Navigate to result when finished: wait for showdown popup to clear first
  useEffect(() => {
    if (view?.status === 'finished' && !showdownActive) {
      // A tournament table hands back to its tournament; a table shows its result.
      let active = true
      api.sng(token, tableId)
        .then(() => { if (active) setScreen('result', { tableId }) })
        .catch(() => { if (active) setScreen('result', { tableId }) })
      return () => { active = false }
    }
  }, [view?.status, showdownActive, tableId, token, setScreen])

  const handleAction = useCallback(
    (action: ActionType, amount?: number): boolean => {
      const sent = socketRef.current?.send({
        type: 'action',
        tableId,
        action,
        amount,
        seq: lastSeqRef.current,
      })
      if (!sent) {
        showToast('Not connected')
      }
      return Boolean(sent)
    },
    [tableId, showToast],
  )

  const sendWs = useCallback(
    (msg: Record<string, unknown>) => { socketRef.current?.send(msg) },
    [],
  )

  const exitAfterBust = () => {
    clearTable()
    setScreen('lobby')
  }

  return (
    <div style={{ height: '100%', position: 'relative' }}>
      {view && (
        <Table
          view={view}
          wsStatus={wsStatus}
          nameMap={nameMap}
          photoMap={photoMap}
          onAction={handleAction}
          onSoundPreferenceChange={sound.refreshTurn}
          onExitAfterBust={exitAfterBust}
          onBack={() => { socketRef.current?.send({ type: 'back', tableId }) }}
          onSendWs={sendWs}
        />
      )}
      {!view && (
        <div style={{
          height: '100%',
          background: `radial-gradient(ellipse at 50% 42%, ${T.feltMid} 0%, ${T.base} 70%)`,
        }} />
      )}
      {/* Spinner: bottom-left, only while waiting for first state message */}
      {!view && (
        <div style={{
          position: 'absolute',
          bottom: 'max(20px, calc(env(safe-area-inset-bottom) + 12px))',
          left: 20,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: T.glass,
          border: `1px solid ${T.border}`,
          borderRadius: 20,
          padding: '6px 12px 6px 8px',
          backdropFilter: 'blur(8px)',
        }}>
          <svg width="16" height="16" viewBox="0 0 16 16" style={{ animation: 'spin 0.9s linear infinite', flexShrink: 0 }}>
            <circle cx="8" cy="8" r="6" fill="none" stroke={T.border} strokeWidth="2" />
            <path d="M8 2 A6 6 0 0 1 14 8" fill="none" stroke={T.textPurple} strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span style={{ fontFamily: T.sans, fontSize: 12, fontWeight: 600, color: T.textPurple }}>
            Connecting…
          </span>
          <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
      )}
    </div>
  )
}
