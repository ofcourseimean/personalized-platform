import { browserResultUncertain } from '../../browser-connection/budget'
import { browserInterruptionMessages, browserToolInterruption, type BrowserInterruption } from '../../browser-connection/taskInterruption'
import { AgentToolRegistry } from './toolRegistry'
import type { AgentSession, AgentToolDefinition, AgentToolResult } from './types'

export type RemoteAction = 'browser_query' | 'assist'
const webTools = new Set([
  'web.search', 'web.read_page', 'web.read_json', 'web.live_status',
  'browser.status', 'browser.tabs', 'browser.read_page', 'browser.read_content',
  'browser.observe', 'browser.ensure_page', 'browser.act', 'browser.locate','browser.extract',
  'browser.verify', 'browser.collect', 'browser.verify_collection',
  'browser.followed_live', 'browser.creator_activity',
])

function permitted(action: RemoteAction, tool: AgentToolDefinition) {
  if (tool.risk === 'critical' || tool.risk === 'high' || tool.computer?.destructive || tool.capability === 'delete') return false
  if (webTools.has(tool.name)) return !tool.computer && (tool.scope === 'web' || tool.name === 'browser.status')
  if (action !== 'assist' || /^(device|task|operation|companion|browser|web)\./.test(tool.name)) return false
  if (tool.computer) {
    // A remote delegation cannot stand in for local confirmation of arbitrary input,
    // process execution, clipboard reads, recording or unrestricted file writes.
    return ['computer.takeover', 'app.list', 'system.open', 'window.list', 'window.focus', 'window.move',
      'file.list', 'file.search', 'file.count', 'file.read_text', 'system.notify'].includes(tool.name)
  }
  return tool.capability !== 'system'
}

// Build a separate registry. Both direct calls and model calls resolve against it,
// even if the local permission engine would automatically allow a wider grant.
export function remoteRegistry(source: AgentToolRegistry, action: RemoteAction) {
  const registry = new AgentToolRegistry()
  for (const definition of source.definitions()) {
    if (!permitted(action, definition)) continue
    const tool = source.lookup(definition.name)!
    if (action === 'browser_query' && definition.name === 'browser.act') {
      const schema = definition.inputSchema
      const operation = { ...schema.properties.operation, enum: ['invoke', 'navigate', 'search', 'fill', 'select', 'scroll'] }
      registry.register({ ...tool, definition: { ...definition, inputSchema: {
        ...schema, properties: { ...schema.properties, operation },
      } } })
    } else registry.register(tool)
  }
  return registry
}

export type RemoteReceipt = {
  phase: 'completed' | 'failed' | 'waiting' | 'uncertain' | 'submitted' | 'cancelled'
  answer: string
  browserInterruption?: BrowserInterruption
}

function interrupted(phase: 'waiting' | 'uncertain', reason: BrowserInterruption, answer: string = browserInterruptionMessages[reason]): RemoteReceipt {
  return { phase, answer, browserInterruption: reason }
}

function browserActionDispatched(event: { name: string; result: AgentToolResult }) {
  if (event.name !== 'browser.act' || !event.result.success) return false
  const receipt = event.result.data as { verified?: boolean; data?: { actionStatus?: string } } | undefined
  return receipt?.verified === true && receipt.data?.actionStatus === 'dispatched'
}

export function remoteReceipt(result: { text: string; session: AgentSession; execution: { phase: string }; browserOutcome?: 'verified' | 'partial' | 'uncertain' | 'needs_user'; browserActionUncertain?: boolean; browserInterruption?: BrowserInterruption }, action?: RemoteAction, privacyDeclined = false): RemoteReceipt {
  const answer = result.text.trim()
  const events = result.session.events.filter(event => event.type === 'tool_result')
  const last = events.at(-1)
  if (result.browserActionUncertain || result.browserOutcome === 'uncertain' ||
    result.execution.phase !== 'verified' && events.some(event => browserResultUncertain(event.name, event.result))) {
    return interrupted('uncertain', 'unknown_action')
  }
  if (answer && result.browserOutcome === 'verified') return { phase: 'completed', answer }
  if (result.browserOutcome === 'partial') return interrupted('waiting', 'partial', answer || undefined)
  if (result.execution.phase !== 'verified' && events.some(browserActionDispatched)) {
    return interrupted('uncertain', 'unknown_action')
  }
  if (privacyDeclined) return interrupted('waiting', 'privacy_review')
  if (result.browserInterruption) return interrupted('waiting', result.browserInterruption, answer || undefined)
  const browserReason = last?.name.startsWith('browser.') ? browserToolInterruption(last.result) : undefined
  if (browserReason) return interrupted(browserReason === 'unknown_action' ? 'uncertain' : 'waiting', browserReason)
  const followed = last?.name === 'browser.followed_live' && last.result.success
    ? last.result.data as { verified?: boolean; data?: { loggedIn?: boolean; complete?: boolean } } | undefined
    : undefined
  if (followed?.verified && followed.data?.loggedIn === true && followed.data.complete === false) {
    return interrupted('waiting', 'partial', answer || undefined)
  }
  if (action === 'browser_query' || result.browserOutcome === 'needs_user') {
    if (result.execution.phase === 'clarifying') return interrupted('waiting', 'target', answer || undefined)
    if (result.browserOutcome === 'needs_user') return interrupted('waiting', 'unverified')
  }
  if (!answer) return interrupted('uncertain', 'unverified')
  if (result.execution.phase === 'clarifying') return { phase: 'waiting', answer }
  if (!last) return { phase: 'uncertain', answer }
  if (!last.result.success) return action === 'browser_query'
    ? { phase: 'failed', answer: browserInterruptionMessages.unverified, browserInterruption: 'unverified' }
    : { phase: 'failed', answer }
  if (last.name === 'computer.takeover') return { phase: 'waiting', answer }
  if (last.name === 'system.open' || last.name === 'app.open') return { phase: 'submitted', answer }
  const receipt = last.result.data as { goalVerified?: boolean; verified?: boolean; data?: { complete?: boolean; loggedIn?: boolean; actionStatus?: string } } | undefined
  const verifiedBrowser = result.execution.phase === 'verified' && (
    (['browser.verify', 'browser.verify_collection'].includes(last.name) && receipt?.goalVerified === true)
    || last.name === 'browser.extract'
    || (last.name === 'browser.act' && receipt?.verified === true && receipt.data?.actionStatus === 'downloaded')
  )
  const verifiedLive = followed?.verified === true && followed.data?.loggedIn === true && followed.data.complete === true
  if (verifiedBrowser || verifiedLive) return { phase: 'completed', answer }
  return action === 'browser_query'
    ? interrupted('uncertain', 'unverified')
    : { phase: 'uncertain', answer }
}
