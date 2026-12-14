/** A failure can request another observation, never a repeat of a write.
 * The same counters apply to model turns and local page adapters. */
export class BrowserRecovery {
  private stale = 0
  private loading = 0
  private tabs = 0
  private uncertain = false
  get observationOnly() { return this.uncertain }
  markUncertain() { this.uncertain = true }
  changed() { this.stale = 0 }
  ready() { this.loading = 0 }
  refresh() { return this.stale++ < 2 }
  wait() { return this.loading++ < 2 }
  reopen() { return !this.uncertain && this.tabs++ < 1 }
  async retryObservation(code: string | undefined) {
    if (code === 'BROWSER_STALE') return this.refresh()
    if (code !== 'BROWSER_PAGE_PENDING' || !this.wait()) return false
    await new Promise(resolve=>setTimeout(resolve,350))
    return true
  }
}
