// Native Android owns delivery while the activity is hidden. A pending HTTP
// response from the previous foreground must never take ownership back.
export class LinkPolling {
  private generation = 0
  private paused = false
  private stopped = false
  private running = false
  private current?: Promise<void>
  private wake?: () => void
  private readonly sync: (wait: number, active: () => boolean) => Promise<void>
  private readonly offline: (error: unknown) => void

  constructor(sync: (wait: number, active: () => boolean) => Promise<void>, offline: (error: unknown) => void) {
    this.sync = sync
    this.offline = offline
  }

  private lifetime() {
    const generation = this.generation
    return () => !this.stopped && !this.paused && generation === this.generation
  }

  stop() {
    this.stopped = true
    this.wake?.()
  }

  pause(paused: boolean) {
    if (this.stopped || this.paused === paused) return
    this.generation++
    this.paused = paused
    this.current = undefined
    this.wake?.()
  }

  tick() {
    if (this.stopped || this.paused) return Promise.resolve()
    this.wake?.()
    if (!this.current) {
      const active = this.lifetime()
      this.current = this.sync(0, active)
        .catch(error => { if (active()) this.offline(error) })
        .finally(() => { if (active()) this.current = undefined })
    }
    return this.current
  }

  async start(wait: number) {
    if (this.running || this.stopped) return
    this.running = true
    let backoff = 2_000
    while (!this.stopped) {
      if (this.paused) {
        await new Promise<void>(resolve => { this.wake = () => { this.wake = undefined; resolve() } })
        backoff = 2_000
        continue
      }
      const active = this.lifetime()
      try {
        await this.sync(wait, active)
        backoff = 2_000
      } catch (error) {
        if (!active()) continue
        this.offline(error)
        if (!active()) continue
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => this.wake?.(), backoff)
          this.wake = () => { clearTimeout(timer); this.wake = undefined; resolve() }
        })
        backoff = Math.min(backoff * 2, 15_000)
      }
    }
  }
}
