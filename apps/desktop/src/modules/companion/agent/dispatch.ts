import type { RunAgentInput } from './runtime'
import type { AgentAuditRecord, AgentToolCall, AgentToolResult } from './types'
import { permissionDeniedResult } from './permission'
import { withCancellation } from './runtimeControl'
import { prepareAssist } from './deviceLinkTools'
import { stripCompanionAddress } from '../../../domain/companionIdentity'

function auditArguments(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => {
    if (/password|secret|token|key|content/i.test(key)) return [key, '[redacted]']
    return [key, typeof item === 'string' ? `[string:${item.length}]` : item]
  }))
}

// All dispatches, including reads proposed after a failure, check live permission
// again after confirmation. A capability request itself never dispatches a tool.
export async function dispatch(input: RunAgentInput, call: AgentToolCall, options: {
  sessionId: string
  readBlock?: string
  privateTarget: boolean
  plannedDelivery: boolean
  guard(): void
  onPermit(): void
  project?(call: AgentToolCall, raw: AgentToolResult): AgentToolResult
}) {
  let readBlock=options.readBlock
  const {sessionId, plannedDelivery, privateTarget, guard, onPermit, project} = options
  const started = performance.now()
  const tool = input.registry.lookup(call.name)
  let decision = tool ? input.permissions.check(tool.definition, call.arguments) : { allowed: true, reason: '工具不存在，由 Registry 返回错误' }
  if (readBlock) decision = { allowed: false, reason: readBlock }
  let confirmed = false
  let assist:Awaited<ReturnType<typeof prepareAssist>>
  const neededConfirmation = Boolean(decision.requiresConfirmation)
  if (neededConfirmation && call.name==='device.run' && input.requestPermission) {
    try {
      assist=await withCancellation(prepareAssist(call,stripCompanionAddress(input.message,input.context.companion.name)),input.signal)
    } catch(error) {
      readBlock=error instanceof Error?error.message:'无法核对代办设备。'
      decision={allowed:false,reason:readBlock}
    }
    guard()
  }
  if (tool && decision.requiresConfirmation && input.requestPermission) {
    input.onStatus?.({ phase: 'waiting_permission', toolName: call.name })
    confirmed = await withCancellation(input.requestPermission({ call:assist?.prompt??call, tool: tool.definition }), input.signal)
  }
  guard()
  if (tool && !readBlock) decision = input.permissions.check(tool.definition, call.arguments)
  const permitted = (!neededConfirmation || confirmed) && (decision.allowed || (confirmed && Boolean(decision.requiresConfirmation)))
  const denialReason = readBlock ?? ((neededConfirmation && !confirmed) || decision.requiresConfirmation
    ? input.requestPermission ? '用户取消了这次操作' : '当前界面无法显示操作确认'
    : decision.reason)
  if (permitted) onPermit()
  const rawResult = permitted ? await withCancellation(input.registry.execute(call, input.services, { confirmed, automaticPermission:decision.allowed, signal:input.signal, matchesApprovedPeer:assist?.matchesApprovedPeer }), input.signal) : permissionDeniedResult(denialReason)
  guard()
  const result = project?.(call, rawResult) ?? rawResult
  const durationMs = Math.max(0, Math.round(performance.now() - started))
  const auditRecord: AgentAuditRecord = {
    id: `agent-audit-${crypto.randomUUID()}`,
    timestamp: new Date().toISOString(),
    sessionId: sessionId,
    toolName: call.name,
    arguments: plannedDelivery ? { browserPlan: true } : call.name.startsWith('browser.') ? { browserRead: true } : call.name.startsWith('operation.') ? { redactedMethod: true } : auditArguments(call.arguments),
    permissionDecision: permitted ? 'allowed' : 'denied',
    resultStatus: result.success ? 'success' : 'error',
    durationMs,
    errorCode: result.error?.code,
    errorDetail: (call.name === 'web.search' || Boolean(tool?.definition.computer)) ? result.error?.message.slice(0, 400) : undefined,
    target: !privateTarget && tool?.definition.computer?.targetArgument && call.arguments && typeof call.arguments === 'object' ? String((call.arguments as Record<string, unknown>)[tool.definition.computer.targetArgument] ?? '').slice(0, 260) : undefined,
    confirmed,
    permissionReason: decision.reason,
  }
  return {result, auditRecord}
}
