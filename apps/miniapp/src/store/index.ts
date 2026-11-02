import { create } from 'zustand'
import type { Screen, WsStatus, ClientView, MeResponse, WsEvent, ActionType } from '../types.js'

interface AppStore {
  // Auth (in memory only)
  token: string | null
  me: MeResponse | null

  // Navigation
  screen: Screen
  sngId: string | null
  tableId: string | null
  lobbyTab: 'games' | 'tournaments' | 'create'

  // Table state (always REPLACED, never merged)
  view: ClientView | null
  lastSeq: number

  // Connection
  wsStatus: WsStatus
  // Changes whenever the server rejects an action, so the action bar can
  // immediately become usable again without waiting for another state frame.
  actionResultVersion: number

  // Animation queue (event-driven)
  pendingEvents: WsEvent[]

  // Toast
  toast: { message: string; id: number } | null

  // Pre-action
  preAction: ActionType | null

  // Hand awards — scoped to a specific hand so stale awards from a previous
  // hand never accidentally re-surface after the popup dismisses.
  handAwards: { userId: string; amount: number; handName?: string; reason?: string }[]
  handAwardsHandNumber: number | null   // which hand these awards belong to
  showdownActive: boolean

  // Display names (userId → display name)
  nameMap: Record<string, string>
  setNameMap: (nameMap: Record<string, string>) => void
  // Telegram profile photos received with the table's ready message.
  photoMap: Record<string, string | null>
  setPhotoMap: (photoMap: Record<string, string | null>) => void

  // Persistent game log (append-only, survives hand transitions)
  gameLog: string[]
  addLogEntry: (entry: string) => void
  clearGameLog: () => void

  // Actions
  setToken: (token: string) => void
  setMe: (me: MeResponse) => void
  setScreen: (screen: Screen, opts?: { sngId?: string; tableId?: string }) => void
  setLobbyTab: (tab: 'games' | 'tournaments' | 'create') => void
  clearTable: () => void
  replaceView: (view: ClientView, seq: number) => void
  setWsStatus: (status: WsStatus) => void
  acknowledgeAction: () => void
  addEvent: (event: WsEvent) => void
  consumeEvents: () => WsEvent[]
  showToast: (message: string) => void
  clearToast: () => void
  setPreAction: (action: ActionType | null) => void
  addHandAward: (userId: string, amount: number, handNumber: number, handName?: string, reason?: string) => void
  clearHandAwards: () => void
  clearHandAwardsForHand: (handNumber: number) => void
  setShowdownActive: (active: boolean) => void
}

export const useStore = create<AppStore>((set, get) => ({
  token: null,
  me: null,
  screen: 'lobby',
  sngId: null,
  tableId: null,
  lobbyTab: 'games',
  view: null,
  lastSeq: 0,
  wsStatus: 'connecting',
  actionResultVersion: 0,
  pendingEvents: [],
  toast: null,
  preAction: null,
  handAwards: [],
  handAwardsHandNumber: null,
  showdownActive: false,
  nameMap: {},
  photoMap: {},
  gameLog: [],

  setToken: (token) => set({ token }),
  setMe: (me) => set({ me }),

  setScreen: (screen, opts) =>
    set({
      screen,
      sngId: opts?.sngId ?? get().sngId,
      tableId: opts?.tableId ?? get().tableId,
    }),

  setLobbyTab: (lobbyTab) => set({ lobbyTab }),

  clearTable: () => set({
    sngId: null,
    tableId: null,
    view: null,
    lastSeq: 0,
    actionResultVersion: 0,
    pendingEvents: [],
    preAction: null,
    handAwards: [],
    handAwardsHandNumber: null,
    showdownActive: false,
    gameLog: [],
    toast: null,
  }),

  // CRITICAL: REPLACE not merge
  // Always clear handAwards on hand change — with showdownTransitionMs > 0 the
  // gateway sends pot_awarded events and the new-hand state in separate ticks
  // (4.5 s apart), so there is no risk of wiping awards before the UI sees them.
  // The old guard (!showdownActive) caused awards to accumulate across hands when
  // a new hand also ended quickly before the previous hand's client timer fired.
  replaceView: (view, seq) => {
    const { handAwardsHandNumber } = get()
    // Clear awards if they belong to a different hand than the incoming view.
    // This catches: normal hand transitions, reconnects mid-next-hand, and any
    // race where stale awards would re-surface on a popup for the wrong hand.
    const awardsStale = handAwardsHandNumber !== null && handAwardsHandNumber !== view.handNumber
    if (awardsStale) {
      set({ view, lastSeq: seq, handAwards: [], handAwardsHandNumber: null, showdownActive: false })
    } else {
      set({ view, lastSeq: seq })
    }
  },

  setWsStatus: (wsStatus) => set({ wsStatus }),
  acknowledgeAction: () => set((state) => ({ actionResultVersion: state.actionResultVersion + 1 })),

  addEvent: (event) =>
    set((state) => ({ pendingEvents: [...state.pendingEvents, event] })),

  consumeEvents: () => {
    const events = get().pendingEvents
    set({ pendingEvents: [] })
    return events
  },

  showToast: (message) => set({ toast: { message, id: Date.now() } }),
  clearToast: () => set({ toast: null }),

  setPreAction: (preAction) => set({ preAction }),

  addHandAward: (userId, amount, handNumber, handName, reason) =>
    set((state) => {
      // Discard awards from a previous hand if a new one arrives before the popup clears
      const fresh = state.handAwardsHandNumber === handNumber
      return {
        handAwards: fresh
          ? [...state.handAwards, { userId, amount, handName, reason }]
          : [{ userId, amount, handName, reason }],
        handAwardsHandNumber: handNumber,
      }
    }),

  clearHandAwards: () => set({ handAwards: [], handAwardsHandNumber: null, showdownActive: false }),

  clearHandAwardsForHand: (handNumber) =>
    set((state) => state.handAwardsHandNumber === handNumber
      ? { handAwards: [], handAwardsHandNumber: null, showdownActive: false }
      : state),

  setShowdownActive: (active) => set({ showdownActive: active }),

  setNameMap: (nameMap) => set({ nameMap }),
  setPhotoMap: (photoMap) => set({ photoMap }),

  addLogEntry: (entry) =>
    set((state) => ({ gameLog: [...state.gameLog, entry] })),

  clearGameLog: () => set({ gameLog: [] }),
}))
