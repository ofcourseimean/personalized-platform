import { browserResultUncertain } from '../../browser-connection/budget'
import { AgentToolRegistry } from './toolRegistry'
import type { AgentSession, AgentToolDefinition } from './types'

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

type RemoteReceipt = {
  phase: 'completed' | 'failed' | 'waiting' | 'uncertain' | 'submitted' | 'cancelled'
  answer: string
}
export function remoteReceipt(result: { text: string; session: AgentSession; execution: { phase: string }; browserOutcome?: 'verified' | 'partial' | 'uncertain' | 'needs_user'; browserActionUncertain?: boolean }): RemoteReceipt {
  const answer = result.text.trim()
  const events = result.session.events.filter(event => event.type === 'tool_result')
  const last = events.at(-1)
  if (!answer) return { phase: 'uncertain', answer: '目标电脑没有返回可核验的结果。' }
  if (result.browserActionUncertain) return { phase: 'uncertain', answer }
  if (result.browserOutcome === 'verified') return { phase: 'completed', answer }
  if (result.browserOutcome === 'partial' || result.browserOutcome === 'needs_user') return { phase: 'waiting', answer }
  if (result.browserOutcome === 'uncertain') return { phase: 'uncertain', answer }
  if (result.execution.phase !== 'verified' && events.some(event => browserResultUncertain(event.name, event.result))) {
    return { phase: 'uncertain', answer: '先前的网页操作可能已经执行，但尚未核实结果。请核对页面后再决定是否继续。' }
  }
  if (result.execution.phase === 'clarifying') return { phase: 'waiting', answer }
  if (!last) return { phase: 'uncertain', answer }
  if (!last.result.success) return { phase: last.result.error?.browserCode === 'BROWSER_ACTION_UNKNOWN' ? 'uncertain' : 'failed', answer }
  if (last.name === 'computer.takeover') return { phase: 'waiting', answer }
  if (last.name === 'system.open' || last.name === 'app.open') return { phase: 'submitted', answer }
  const receipt = last.result.data as { goalVerified?: boolean; verified?: boolean; data?: { complete?: boolean; loggedIn?: boolean; actionStatus?: string } } | undefined
  const verifiedBrowser = result.execution.phase === 'verified' && (
    (['browser.verify', 'browser.verify_collection'].includes(last.name) && receipt?.goalVerified === true)
    || last.name === 'browser.extract'
    || (last.name === 'browser.act' && receipt?.verified === true && receipt.data?.actionStatus === 'downloaded')
  )
  const verifiedLive = last.name === 'browser.followed_live' && receipt?.verified === true &&
    receipt.data?.loggedIn === true && receipt.data.complete === true
  if (verifiedBrowser || verifiedLive) return { phase: 'completed', answer }
  return { phase: 'uncertain', answer }
}
