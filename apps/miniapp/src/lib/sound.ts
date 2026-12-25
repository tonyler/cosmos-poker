const CLIPS = {
  check: ['chip-lay-3'],
  fold: ['card-slide-1', 'card-slide-4'],
  call: ['chip-lay-1'],
  bet: ['chips-stack-2'],
  raise: ['chips-stack-4'],
  allin: ['chips-collide-3'],
  shuffle: ['card-shuffle'],
  deal: ['card-place-1', 'card-place-2', 'card-place-3'],
  reveal: ['card-fan-1'],
  blinds: ['chips-handle-2'],
  pot: ['chips-stack-6'],
  split: ['chips-collide-1'],
} as const

// Frequency, start time, and duration in seconds.
const TONES = {
  turn: [[660, 0, .12], [990, .11, .2]],
  warning: [[820, 0, .15]],
  timeout: [[440, 0, .13], [294, .12, .23]],
  level: [[392, 0, .1], [523, .11, .14]],
  win: [[523, 0, .1], [659, .09, .1], [784, .18, .22]],
  eliminated: [[349, 0, .14], [262, .14, .23]],
  ready: [[523, 0, .1], [698, .12, .16]],
  finish: [[392, 0, .12], [523, .14, .22]],
  rejected: [[220, 0, .12]],
  bonk: [[190, 0, .09], [118, .05, .14]],
} as const

export type Sound = keyof typeof CLIPS | keyof typeof TONES
export type SoundGroup = 'alerts' | 'table'
export const DEFAULT_SOUND_PREFERENCES = { alerts: true, table: true }

class PokerSound {
  private context?: AudioContext
  private buses?: Record<SoundGroup, GainNode>
  private samples = new Map<string, AudioBuffer>()
  private loading = new Set<string>()
  private variants = new Map<Sound, number>()
  private resuming?: Promise<void>
  preferences = { ...DEFAULT_SOUND_PREFERENCES }

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem('poker-sounds') ?? '{}')
      for (const group of ['alerts', 'table'] as const) {
        if (typeof saved?.[group] === 'boolean') this.preferences[group] = saved[group]
      }
    } catch {
      // Audio still works when browser storage is unavailable.
    }
  }

  setEnabled(group: SoundGroup, enabled: boolean) {
    this.preferences = { ...this.preferences, [group]: enabled }
    if (this.buses) this.buses[group].gain.value = enabled ? 1 : 0
    try {
      localStorage.setItem('poker-sounds', JSON.stringify(this.preferences))
    } catch {
      // Keep the preference for this session.
    }
  }

  unlock = async () => {
    try {
      if (!this.context) {
        const AudioContextClass = window.AudioContext ??
          (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!AudioContextClass) return
        const context = new AudioContextClass()
        const alerts = context.createGain()
        const table = context.createGain()
        this.context = context
        this.buses = { alerts, table }
        for (const group of ['alerts', 'table'] as const) {
          this.buses[group].gain.value = this.preferences[group] ? 1 : 0
          this.buses[group].connect(context.destination)
        }
        if (context.state === 'running') {
          this.preload()
          window.dispatchEvent(new Event('poker-audio-ready'))
          return
        }
      }
      const context = this.context
      if (context.state === 'running') {
        this.preload()
        return
      }
      if (!this.resuming) {
        this.resuming = context.resume().then(() => {
          this.preload()
          window.dispatchEvent(new Event('poker-audio-ready'))
        }).finally(() => { this.resuming = undefined })
      }
      await this.resuming
    } catch {
      // The browser may block audio until another user gesture.
    }
  }

  play(sound: Sound, group: SoundGroup): boolean {
    const context = this.context
    if (!this.preferences[group]) return false
    if (!context || context.state !== 'running' || !this.buses) return false
    if (group === 'table' && document.hidden) return false

    const bus = this.buses[group]
    if (sound in TONES) {
      const start = context.currentTime
      for (const [frequency, delay, duration] of TONES[sound as keyof typeof TONES]) {
        const oscillator = context.createOscillator()
        const envelope = context.createGain()
        const at = start + delay
        oscillator.frequency.value = frequency
        envelope.gain.setValueAtTime(.001, at)
        envelope.gain.exponentialRampToValueAtTime(group === 'alerts' ? .14 : .06, at + .014)
        envelope.gain.exponentialRampToValueAtTime(.001, at + duration)
        oscillator.connect(envelope).connect(bus)
        oscillator.start(at)
        oscillator.stop(at + duration)
      }
      return true
    }

    const clips = CLIPS[sound as keyof typeof CLIPS]
    const index = this.variants.get(sound) ?? 0
    this.variants.set(sound, index + 1)
    const sample = this.samples.get(clips[index % clips.length]) ?? clips.map((clip) => this.samples.get(clip)).find(Boolean)
    if (!sample) return false
    const source = context.createBufferSource()
    const gain = context.createGain()
    gain.gain.value = sound === 'deal' ? .13 : .23
    source.buffer = sample
    source.connect(gain).connect(bus)
    source.start()
    return true
  }

  private preload() {
    const context = this.context
    if (!context) return
    for (const name of Object.values(CLIPS).flat()) {
      if (this.loading.has(name) || this.samples.has(name)) continue
      this.loading.add(name)
      void fetch(`${import.meta.env.BASE_URL}audio/${name}.wav`)
        .then((response) => {
          if (!response.ok) throw new Error('Audio unavailable')
          return response.arrayBuffer()
        })
        .then((bytes) => context.decodeAudioData(bytes))
        .then((sample) => { this.samples.set(name, sample) })
        .catch(() => {})
        .finally(() => { this.loading.delete(name) })
    }
  }
}

export const pokerSound = new PokerSound()
