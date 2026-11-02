type Status = 'connecting' | 'connected' | 'disconnected' | 'reconnecting'

// Application-level pings are used instead of relying on TCP alone: mobile
// browsers can retain a stale WebSocket after a network or background change.
const HEARTBEAT_INTERVAL_MS = 15_000
const HEARTBEAT_TIMEOUT_MS = 8_000

export class SocketManager {
  private ws: WebSocket | null = null
  private destroyed = false
  private backoff = 1000
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatTimeout: ReturnType<typeof setTimeout> | null = null
  private _status: Status = 'connecting'
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly onMessage: (msg: unknown) => void,
    private readonly onStatusChange: (status: Status) => void,
  ) {
    this.connect()
    document.addEventListener('visibilitychange', this.handleVisibility)
  }

  private handleVisibility = () => {
    if (!document.hidden && this._status !== 'connected') {
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
      this.connect()
    } else if (!document.hidden) {
      // A visible app gets an immediate health check rather than waiting for
      // the next interval after a phone has been asleep.
      this.sendHeartbeat()
    }
  }

  private connect() {
    if (this.destroyed || this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) return
    this.stopHeartbeat()
    this.setStatus('connecting')
    const ws = new WebSocket(this.url)
    this.ws = ws

    ws.onopen = () => {
      this.backoff = 1000
      // A TCP/WebSocket connection is not usable for game actions until the
      // gateway has authenticated it. Keep controls disabled until `ready`.
      ws.send(JSON.stringify({ type: 'auth', token: this.token }))
      this.startHeartbeat()
    }

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data as string) as { type?: string }
        // Authentication also subscribes this socket and sends a fresh state
        // snapshot. There is no event replay/resume phase to race with actions.
        if (msg.type === 'ready') this.setStatus('connected')
        if (msg.type === 'pong') this.clearHeartbeatTimeout()
        this.onMessage(msg)
      } catch {
        // ignore parse errors
      }
    }

    ws.onclose = () => {
      if (ws !== this.ws) return
      this.stopHeartbeat()
      if (this.destroyed) return
      this.setStatus('reconnecting')
      this.reconnectTimer = setTimeout(() => this.connect(), this.backoff)
      this.backoff = Math.min(this.backoff * 2, 16000)
    }
  }

  private startHeartbeat() {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS)
  }

  private sendHeartbeat() {
    if (this.ws?.readyState !== WebSocket.OPEN || this.heartbeatTimeout) return
    this.ws.send(JSON.stringify({ type: 'ping' }))
    this.heartbeatTimeout = setTimeout(() => {
      this.heartbeatTimeout = null
      // Closing triggers the usual reconnect path. Do not schedule a second
      // reconnect here so every connection follows the same backoff policy.
      this.ws?.close()
    }, HEARTBEAT_TIMEOUT_MS)
  }

  private clearHeartbeatTimeout() {
    if (this.heartbeatTimeout) clearTimeout(this.heartbeatTimeout)
    this.heartbeatTimeout = null
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    this.clearHeartbeatTimeout()
  }

  send(msg: unknown): boolean {
    // TCP open is not enough: until `ready`, the gateway has not authenticated
    // or subscribed this socket, so game actions must remain unsendable.
    if (this._status !== 'connected' || this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(msg))
    return true
  }

  get status(): Status {
    return this._status
  }

  private setStatus(s: Status) {
    this._status = s
    this.onStatusChange(s)
  }

  destroy() {
    this.destroyed = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.stopHeartbeat()
    document.removeEventListener('visibilitychange', this.handleVisibility)
    this.ws?.close()
  }
}
