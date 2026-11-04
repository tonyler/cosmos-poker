import { useEffect, useRef, useState, useCallback } from 'react'
import { SocketManager } from '../lib/socket.js'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { Table } from '../components/table/Table.js'
import type { ActionType, ServerMsg, WsEvent } from '../types.js'

const ACTION_VERB: Record<string, string> = {
  fold: 'folds', check: 'checks', call: 'calls',
  bet: 'bets', raise: 'raises', allin: 'goes all-in',
}
const STREET_LABEL: Record<string, string> = {
  flop: '── Flop ──', turn: '── Turn ──', river: '── River ──', showdown: '── Showdown ──',
}

function appendLogEntry(
  e: WsEvent,
  nameMap: Record<string, string>,
  _myUserId: string | null,
  add: (s: string) => void,
) {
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
        ? ' — all other players folded'
        : ''
    add(`${name(e.userId)} wins ${amount.toLocaleString()}${outcome}`)
  } else if (e.type === 'player_eliminated' && e.userId) {
    const place = e.payload.finishPlace as number
    add(`${name(e.userId)} eliminated (place #${place})`)
  }
}

const WS_URL: string = (typeof import.meta !== 'undefined' && (import.meta as { env?: { VITE_WS_URL?: string } }).env?.VITE_WS_URL) || 'ws://localhost:4000'

export function TableScreen() {
  const token = useStore((s) => s.token)!
  const tableId = useStore((s) => s.tableId)!
  const view = useStore((s) => s.view)
  const lastSeq = useStore((s) => s.lastSeq)
  const wsStatus = useStore((s) => s.wsStatus)
  const preAction = useStore((s) => s.preAction)
  const showdownActive = useStore((s) => s.showdownActive)

  const replaceView = useStore((s) => s.replaceView)
  const addEvent = useStore((s) => s.addEvent)
  const setWsStatus = useStore((s) => s.setWsStatus)
  const acknowledgeAction = useStore((s) => s.acknowledgeAction)
  const showToast = useStore((s) => s.showToast)
  const setPreAction = useStore((s) => s.setPreAction)
  const setScreen = useStore((s) => s.setScreen)
  const clearTable = useStore((s) => s.clearTable)
  const addHandAward = useStore((s) => s.addHandAward)
  const setShowdownActive = useStore((s) => s.setShowdownActive)
  const addLogEntry = useStore((s) => s.addLogEntry)
  const setNameMapStore = useStore((s) => s.setNameMap)
  const setPhotoMapStore = useStore((s) => s.setPhotoMap)

  const [nameMap, setNameMap] = useState<Record<string, string>>({})
  const [photoMap, setPhotoMap] = useState<Record<string, string | null>>({})
  const socketRef = useRef<SocketManager | null>(null)
  const lastSeqRef = useRef(lastSeq)
  // Refs so handleMessage closure always sees latest values without socket reconnect
  const nameMapRef = useRef(nameMap)
  const myUserIdRef = useRef<string | null>(null)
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
        myUserIdRef.current = sm.view.myUserId
        currentHandNumberRef.current = sm.view.handNumber
        replaceView(sm.view, sm.seq)
      } else if (msg.type === 'event') {
        const em = msg as Extract<ServerMsg, { type: 'event' }>
        addEvent(em.event)
        appendLogEntry(em.event, nameMapRef.current, myUserIdRef.current, addLogEntry)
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
        showToast((msg as { reason: string }).reason ?? 'Action rejected')
      } else if (msg.type === 'ready') {
        const rm = msg as unknown as { tables: string[]; names?: Record<string, { firstName: string | null; username: string | null; photoUrl?: string | null }> }
        if (rm.names) {
          const flat: Record<string, string> = {}
          const photos: Record<string, string | null> = {}
          for (const [id, u] of Object.entries(rm.names)) {
            flat[id] = u.username ?? u.firstName ?? id.slice(0, 8)
            photos[id] = u.photoUrl ?? null
          }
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
            showToast('This table is no longer active. You can join another one.')
            setScreen('lobby')
          } else {
            showToast('Game is starting…')
            setTimeout(() => {
              if (missingTableSinceRef.current === since) {
                clearTable()
                showToast('This table is no longer active. You can join another one.')
                setScreen('lobby')
              }
            }, 5_000)
          }
        }
      } else if (msg.type === 'room_unavailable') {
        clearTable()
        showToast('This game is unavailable and is being recovered. Please try again shortly.')
        setScreen('lobby')
      }
    },
    [replaceView, addEvent, showToast, acknowledgeAction, addHandAward, setShowdownActive, addLogEntry, setPhotoMapStore, clearTable, setScreen, tableId],
  )

  useEffect(() => {
    const socket = new SocketManager(
      WS_URL,
      token,
      handleMessage,
      setWsStatus,
    )
    socketRef.current = socket
    return () => socket.destroy()
  }, [token, tableId, handleMessage, setWsStatus])

  // Never leave a player trapped on a dead reconnect. A healthy room sends a
  // full state snapshot immediately after socket authentication.
  useEffect(() => {
    if (view) return
    const id = setTimeout(() => {
      clearTable()
      showToast('Unable to reconnect to this table. You can join another one.')
      setScreen('lobby')
    }, 10_000)
    return () => clearTimeout(id)
  }, [view, clearTable, showToast, setScreen])

  // Auto-fire pre-action when it's our turn
  useEffect(() => {
    if (!view || !preAction) return
    if (view.actingUserId !== view.myUserId) return

    const match = view.legalActions.find((la) => {
      if (preAction === 'fold') return la.action === 'fold'
      if (preAction === 'check') {
        return la.action === 'check' || la.action === 'fold'
      }
      if (preAction === 'call') return la.action === 'call' || la.action === 'check'
      return false
    })

    if (match) {
      setPreAction(null)
      const sent = socketRef.current?.send({
        type: 'action',
        tableId,
        action: match.action,
        amount: match.minAmount,
        seq: lastSeqRef.current,
      })
      if (!sent) {
        showToast('Not connected')
      }
    }
  }, [view, preAction, tableId, setPreAction, showToast])

  // Navigate to result when finished — wait for showdown popup to clear first
  useEffect(() => {
    if (view?.status === 'finished' && !showdownActive) {
      // A tournament table hands back to its tournament; a table shows its result.
      let active = true
      api.sng(token, tableId)
        .then((sng) => { if (active) setScreen(sng.parentId ? 'waiting' : 'result', sng.parentId ? { sngId: sng.parentId } : { tableId }) })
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
        showToast('Not connected — action not sent')
      }
      return Boolean(sent)
    },
    [tableId, showToast],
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
          onExitAfterBust={exitAfterBust}
          onBack={() => { socketRef.current?.send({ type: 'back', tableId }) }}
        />
      )}
      {!view && (
        <div style={{
          height: '100%',
          background: 'radial-gradient(ellipse at 50% 45%, #1a1060 0%, #0d0b1e 70%)',
        }} />
      )}
      {/* Spinner: bottom-left, only while waiting for first state message */}
      {!view && (
        <div style={{
          position: 'absolute',
          bottom: 20,
          left: 20,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: 'rgba(13,11,30,0.85)',
          border: '1px solid rgba(167,139,250,0.2)',
          borderRadius: 20,
          padding: '6px 12px 6px 8px',
          backdropFilter: 'blur(6px)',
        }}>
          <svg width="16" height="16" viewBox="0 0 16 16" style={{ animation: 'spin 0.9s linear infinite', flexShrink: 0 }}>
            <circle cx="8" cy="8" r="6" fill="none" stroke="rgba(167,139,250,0.25)" strokeWidth="2" />
            <path d="M8 2 A6 6 0 0 1 14 8" fill="none" stroke="#a78bfa" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span style={{ fontFamily: 'Syne, sans-serif', fontSize: 11, fontWeight: 600, color: '#a78bfa' }}>
            Connecting…
          </span>
          <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
      )}
    </div>
  )
}
