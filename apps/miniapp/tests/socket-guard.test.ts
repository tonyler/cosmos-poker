import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SocketManager } from '../src/lib/socket.js'

// Minimal WebSocket mock
class MockWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSED = 3

  readyState: number = MockWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null

  sentMessages: string[] = []

  send(data: string) {
    if (this.readyState !== MockWebSocket.OPEN) {
      throw new Error('WebSocket not open')
    }
    this.sentMessages.push(data)
  }

  close() {
    this.readyState = MockWebSocket.CLOSED
  }

  simulateOpen() {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  simulateClose() {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.()
  }

  simulateMessage(data: string) {
    this.onmessage?.({ data })
  }
}

let mockWsInstance: MockWebSocket | null = null

describe('SocketManager', () => {
  beforeEach(() => {
    mockWsInstance = null
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = MockWebSocket.OPEN
        static CONNECTING = MockWebSocket.CONNECTING
        static CLOSED = MockWebSocket.CLOSED

        readyState: number
        onopen: (() => void) | null = null
        onmessage: ((e: { data: string }) => void) | null = null
        onclose: (() => void) | null = null
        sentMessages: string[] = []

        constructor() {
          this.readyState = MockWebSocket.CONNECTING
          mockWsInstance = this as unknown as MockWebSocket
        }

        send(data: string) {
          this.sentMessages.push(data)
        }

        close() {
          this.readyState = MockWebSocket.CLOSED
        }
      },
    )

    // Stub document for visibility listener
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('send returns false when WebSocket is not open', () => {
    const onMsg = vi.fn()
    const onStatus = vi.fn()
    const mgr = new SocketManager('ws://test', 'token', onMsg, onStatus)

    // WS is in CONNECTING state (not open)
    const result = mgr.send({ type: 'ping' })
    expect(result).toBe(false)

    mgr.destroy()
  })

  it('send returns true only after the gateway acknowledges readiness', () => {
    const onMsg = vi.fn()
    const onStatus = vi.fn()
    const mgr = new SocketManager('ws://test', 'token', onMsg, onStatus)

    // Simulate open
    if (mockWsInstance) {
      mockWsInstance.readyState = MockWebSocket.OPEN
      mockWsInstance.onopen?.()
      mockWsInstance.onmessage?.({ data: JSON.stringify({ type: 'ready', tables: [] }) })
    }

    const result = mgr.send({ type: 'ping' })
    expect(result).toBe(true)

    mgr.destroy()
  })

  it('sends auth message on open when no tableId', () => {
    const onMsg = vi.fn()
    const onStatus = vi.fn()
    const mgr = new SocketManager('ws://test', 'my-token', onMsg, onStatus)

    if (mockWsInstance) {
      mockWsInstance.readyState = MockWebSocket.OPEN
      mockWsInstance.onopen?.()
      const sent = (mockWsInstance as unknown as { sentMessages: string[] }).sentMessages
      expect(sent.length).toBeGreaterThanOrEqual(1)
      const authMsg = JSON.parse(sent[0]!)
      expect(authMsg.type).toBe('auth')
      expect(authMsg.token).toBe('my-token')
    }

    mgr.destroy()
  })

  it('does not report connected until gateway authentication completes', () => {
    const onMsg = vi.fn()
    const onStatus = vi.fn()
    const mgr = new SocketManager('ws://test', 'my-token', onMsg, onStatus)

    if (mockWsInstance) {
      mockWsInstance.readyState = MockWebSocket.OPEN
      mockWsInstance.onopen?.()
      expect(onStatus).not.toHaveBeenCalledWith('connected')
      mockWsInstance.onmessage?.({ data: JSON.stringify({ type: 'ready', tables: ['table-123'] }) })
      expect(onStatus).toHaveBeenCalledWith('connected')
    }

    mgr.destroy()
  })

  it('calls onMessage callback when message received', () => {
    const onMsg = vi.fn()
    const onStatus = vi.fn()
    const mgr = new SocketManager('ws://test', 'token', onMsg, onStatus)

    if (mockWsInstance) {
      mockWsInstance.onmessage?.({ data: JSON.stringify({ type: 'pong' }) })
      expect(onMsg).toHaveBeenCalledWith({ type: 'pong' })
    }

    mgr.destroy()
  })

  it('sends periodic pings and keeps the connection alive when a pong arrives', () => {
    vi.useFakeTimers()
    const mgr = new SocketManager('ws://test', 'token', vi.fn(), vi.fn())

    if (mockWsInstance) {
      mockWsInstance.readyState = MockWebSocket.OPEN
      mockWsInstance.onopen?.()
    }
    vi.advanceTimersByTime(15_000)
    const sent = mockWsInstance!.sentMessages.map(JSON.parse)
    expect(sent.some(msg => msg.type === 'ping')).toBe(true)

    mockWsInstance?.onmessage?.({ data: JSON.stringify({ type: 'pong' }) })
    vi.advanceTimersByTime(8_000)
    expect(mockWsInstance?.readyState).toBe(MockWebSocket.OPEN)
    mgr.destroy()
  })

  it('closes a socket that does not answer a heartbeat', () => {
    vi.useFakeTimers()
    const mgr = new SocketManager('ws://test', 'token', vi.fn(), vi.fn())

    if (mockWsInstance) {
      mockWsInstance.readyState = MockWebSocket.OPEN
      mockWsInstance.onopen?.()
    }
    vi.advanceTimersByTime(23_000)
    expect(mockWsInstance?.readyState).toBe(MockWebSocket.CLOSED)
    mgr.destroy()
  })
})
