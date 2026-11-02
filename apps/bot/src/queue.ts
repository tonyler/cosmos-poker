export class TelegramQueue {
  private queue: (() => Promise<void>)[] = []
  private running = false
  private readonly intervalMs: number

  constructor(intervalMs = 35) {
    this.intervalMs = intervalMs
  }

  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.queue.push(async () => {
        try {
          resolve(await fn())
        } catch (e) {
          reject(e)
        }
      })
      if (!this.running) this.drain()
    })
  }

  private async drain(): Promise<void> {
    this.running = true
    while (this.queue.length > 0) {
      const fn = this.queue.shift()!
      await fn()
      if (this.queue.length > 0) await new Promise((r) => setTimeout(r, this.intervalMs))
    }
    this.running = false
  }
}
