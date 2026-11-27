// Chess sounds via Web Audio API — no external files
type ChessSoundType = 'move' | 'capture' | 'check' | 'game-over' | 'illegal'

const TONES: Record<ChessSoundType, [number, number, number][]> = {
  // move: two quick clicks
  move: [[1200, 0, 0.04], [900, 0.04, 0.05]],
  // capture: sharper, louder
  capture: [[1600, 0, 0.03], [800, 0.03, 0.08], [600, 0.07, 0.07]],
  // check: alerting two-tone
  check: [[880, 0, 0.1], [1100, 0.12, 0.15]],
  // game-over: descending minor chord
  'game-over': [[523, 0, 0.18], [415, 0.2, 0.22], [311, 0.44, 0.3]],
  // illegal: low thud
  illegal: [[200, 0, 0.12]],
}

class ChessSound {
  private context?: AudioContext

  private getContext(): AudioContext | null {
    if (this.context) return this.context
    try {
      const Ctx = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return null
      this.context = new Ctx()
      return this.context
    } catch {
      return null
    }
  }

  play(sound: ChessSoundType) {
    const ctx = this.getContext()
    if (!ctx) return
    if (ctx.state === 'suspended') {
      void ctx.resume()
    }
    if (ctx.state !== 'running') return

    const now = ctx.currentTime
    for (const [freq, delay, duration] of TONES[sound]) {
      const osc = ctx.createOscillator()
      const env = ctx.createGain()
      const at = now + delay
      osc.type = sound === 'move' || sound === 'capture' ? 'sine' : 'triangle'
      osc.frequency.value = freq
      env.gain.setValueAtTime(0.001, at)
      env.gain.exponentialRampToValueAtTime(0.08, at + 0.01)
      env.gain.exponentialRampToValueAtTime(0.001, at + duration)
      osc.connect(env).connect(ctx.destination)
      osc.start(at)
      osc.stop(at + duration + 0.01)
    }
  }

  unlock() {
    this.getContext()
  }
}

export const chessSound = new ChessSound()
