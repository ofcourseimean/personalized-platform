import { BROWSER_AGENT_LIMITS } from './agentPolicy'
import type { BrowserInteraction } from './native'
import { browserNativeError } from './nativeError'

type ProgressControl = { id: string; name?: string; operation: string }
type ProgressPage = {
  url: string
  text: string
  controls: ProgressControl[]
  loading?: boolean
  loginState?: string
}
type Action = { page: string; target: string; operation: BrowserInteraction['operation'] }
const normalized = (value = '') => value.trim().replaceAll(/\s+/gu, ' ')
const controlKey = (control: ProgressControl) => JSON.stringify([control.operation, normalized(control.name)])
const pageKey = (page: ProgressPage) => JSON.stringify([page.url, normalized(page.text), page.controls.map(controlKey).sort()])

/** Track page state only in the active local browser session. */
export class BrowserProgress {
  private readonly seen = new Set<string>()
  private readonly ineffective = new Map<string, Set<string>>()
  private readonly pending = new Map<string, Action>()
  private advances = 0

  get limits() {
    return {
      requests: Math.min(BROWSER_AGENT_LIMITS.requests, BROWSER_AGENT_LIMITS.initialRequests + 2 * this.advances),
      actions: Math.min(BROWSER_AGENT_LIMITS.actions, BROWSER_AGENT_LIMITS.initialActions + this.advances),
    }
  }

  check(page: ProgressPage, control: ProgressControl, interaction: BrowserInteraction): Action {
    const key = controlKey(control)
    const matching = page.controls.filter(item => controlKey(item) === key)
    const target = JSON.stringify([key, matching.findIndex(item => item.id === control.id), interaction.query])
    const current = pageKey(page)
    if (this.ineffective.get(current)?.has(target)) throw browserNativeError('BROWSER_NO_PROGRESS:')
    return { page: current, target, operation: interaction.operation }
  }

  dispatched(key: string, action: Action) {
    this.pending.set(key, action)
  }

  observe(key: string, page: ProgressPage) {
    if (page.loading || page.loginState && page.loginState !== 'continued') return
    const current = pageKey(page)
    const pending = this.pending.get(key)
    this.pending.delete(key)
    const firstVisit = !this.seen.has(current)
    this.seen.add(current)
    if (!pending) return
    if (pending.page === current) {
      // The managed scroll action already verifies movement on the bound
      // surface. Its next viewport can contain the same text and controls.
      if (pending.operation === 'scroll') return
      const targets = this.ineffective.get(current) ?? new Set<string>()
      targets.add(pending.target)
      this.ineffective.set(current, targets)
      return 'unchanged' as const
    }
    if (firstVisit) this.advances++
  }
}

const notDispatched = new Set([
  'BROWSER_ACTION_BLOCKED', 'BROWSER_ARGUMENT', 'BROWSER_BUDGET', 'BROWSER_BUSY',
  'BROWSER_DISABLED', 'BROWSER_LOGIN_ACTIVE', 'BROWSER_MANAGED_LOGIN', 'BROWSER_NO_PROGRESS',
  'BROWSER_NOT_CONNECTED', 'BROWSER_OFFLINE', 'BROWSER_RUNTIME_INTEGRITY', 'BROWSER_SITE_PERMISSION',
  'BROWSER_STALE', 'BROWSER_UPDATE_REQUIRED',
])

export function browserActionMayHaveDispatched(code?: string) {
  return !code || !notDispatched.has(code)
}
