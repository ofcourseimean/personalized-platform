import type { AgentTask, AgentTaskStep, CompanionAgentAuditEntry } from '../../../domain/models'
import type { AgentApplicationServices } from './applicationServices'
import { AgentPermissionEngine } from './permission'
import { AgentToolRegistry, validateArguments } from './toolRegistry'
import type { AgentToolDefinition } from './types'
import { localRitualTools } from './ritualTools'
import { publicReadTools } from './publicReadTools'
import { projectVerifiedDeviceReceipt, TaskAccessDenied, TaskArgumentError, TaskBusinessFailure, TaskDuplicateRead, TaskStepBlocked, verifyTaskToolOutcome, type DeviceTaskReceipt } from '../../task-kernel/taskOutcome'
import { resolveTaskArguments } from '../../task-kernel/taskReferences'
import { taskReadFingerprint } from './taskArguments'
import { consumeTaskRevision, revisionWrite } from './taskRevisionConsent'

export { resolveTaskArguments } from '../../task-kernel/taskReferences'

const reservedTools = new Set([
  'task.create', 'companion.set_state', 'screen.record_start', 'screen.record_stop', 'computer.takeover',
  'operation.search', 'operation.get', 'operation.prepare', 'operation.propose', 'device.notifications', 'device.choose_file',
])

export function isTaskToolEligible(tool: AgentToolDefinition) {
  return !tool.name.startsWith('browser.') && !reservedTools.has(tool.name) && !localRitualTools.has(tool.name) && !publicReadTools.has(tool.name)
}

export class TaskActionConfirmationRequired extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(reason)
    this.reason = reason
  }
}

function auditArguments(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => {
    if (/password|secret|token|key|content/i.test(key)) return [key, '[redacted]']
    return [key, typeof item === 'string' ? `[string:${item.length}]` : item]
  }))
}

function compactResult(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]'
  if (typeof value === 'string') return value.length > 4000 ? `${value.slice(0, 4000)}…` : value
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => compactResult(item, depth + 1))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, 80).map(([key, item]) => [key, compactResult(item, depth + 1)]))
  }
  return value
}

export function taskReadIsRetryable(definition?: AgentToolDefinition) {
  return definition?.capability === 'read' && definition.risk === 'read_only'
}

export function taskReadCanPlan(definition: AgentToolDefinition) {
  return !definition.computer && !definition.name.startsWith('device.') && isTaskToolEligible(definition) && taskReadIsRetryable(definition)
}

export function resolveAuthorizedTaskArguments(value: unknown, task: AgentTask, stepIndex: number, definitionFor: (name: string) => AgentToolDefinition | undefined, permissions: AgentPermissionEngine) {
  const inspected = new Set<string>()
  const checkSource: NonNullable<Parameters<typeof resolveTaskArguments>[3]> = (source, index) => {
    if (inspected.has(source.id)) return
    inspected.add(source.id)
    const toolName = source.condition?.toolName ?? source.toolName
    if (!toolName) return
    const producer = definitionFor(toolName)
    if (!producer || !isTaskToolEligible(producer)) throw new TaskAccessDenied('前序结果的工具已不可用。')
    const args = resolveTaskArguments(source.condition?.arguments ?? source.arguments, task, index, checkSource)
    const decision = permissions.check(producer, args)
    if (!decision.allowed && (producer.risk === 'read_only' || !decision.requiresConfirmation)) throw new TaskAccessDenied('前序结果的授权已改变。')
  }
  return resolveTaskArguments(value, task, stepIndex, checkSource)
}

interface TaskDispatchOptions {
  signal?: AbortSignal
  beforeDispatch?: () => Promise<void>
  requirePlannableRead?: boolean
}

export class TaskActionRegistry {
  private readonly tools: AgentToolRegistry
  private readonly permissions: AgentPermissionEngine
  private readonly services: AgentApplicationServices
  private readonly sessionId: string
  private readonly onAudit: (entry: CompanionAgentAuditEntry) => void

  constructor(
    tools: AgentToolRegistry,
    permissions: AgentPermissionEngine,
    services: AgentApplicationServices,
    sessionId: string,
    onAudit: (entry: CompanionAgentAuditEntry) => void,
  ) {
    this.tools = tools
    this.permissions = permissions
    this.services = services
    this.sessionId = sessionId
    this.onAudit = onAudit
  }

  definitions() {
    return this.tools.definitions().filter(isTaskToolEligible)
  }

  async execute(step: AgentTaskStep, task: AgentTask, stepIndex: number, options: TaskDispatchOptions = {}) {
    const toolName = step.toolName?.trim()
    const tool = toolName ? this.tools.lookup(toolName) : undefined
    if (!tool || !isTaskToolEligible(tool.definition)) throw new Error(`任务动作不可用：${toolName || '未指定 Tool'}`)
    const proposedWrite = step.replanned && revisionWrite(tool.definition)
    if ((options.requirePlannableRead || step.replanned && !proposedWrite) && !taskReadCanPlan(tool.definition)) throw new TaskAccessDenied('该工具不能用于条件等待或只读重规划。')
    const lookup = (name: string) => this.tools.lookup(name)?.definition
    const resolveArguments = (selected = step, index = stepIndex) =>
      resolveAuthorizedTaskArguments(selected.arguments ?? {}, task, index, lookup, this.permissions)
    const args = resolveArguments()
    const resolvedToolName = tool.definition.name
    let decision = this.permissions.check(tool.definition, args)
    const started = performance.now()
    const audit = (resultStatus: 'success' | 'error', errorCode?: CompanionAgentAuditEntry['errorCode'], errorDetail?: string) => {
      const permissionGranted = decision.allowed || Boolean(decision.requiresConfirmation && step.confirmed)
      this.onAudit({
        id: `agent-audit-${crypto.randomUUID()}`,
        timestamp: new Date().toISOString(),
        sessionId: this.sessionId,
        toolName: resolvedToolName,
        arguments: auditArguments(args),
        permissionDecision: permissionGranted ? 'allowed' : 'denied',
        resultStatus,
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        errorCode,
        errorDetail,
        confirmed: Boolean(step.confirmed),
        permissionReason: decision.reason,
      })
    }
    const assertPermission = () => {
      if (decision.allowed) return
      if (decision.requiresConfirmation) {
        if (!step.confirmed) {
          audit('error', 'PermissionDenied', decision.reason)
          throw new TaskActionConfirmationRequired(decision.reason)
        }
      } else {
        audit('error', 'PermissionDenied', decision.reason)
        throw new TaskAccessDenied(decision.reason)
      }
    }
    options.signal?.throwIfAborted()
    if (!validateArguments(tool.definition, args)) {
      const reason = `任务 Tool 参数不符合要求：${toolName}`
      audit('error', 'InvalidArguments', reason)
      throw new TaskArgumentError(reason)
    }
    if (proposedWrite && (decision.allowed || decision.requiresConfirmation) && !consumeTaskRevision(task, step, args)) {
      throw new TaskActionConfirmationRequired('调整后的写入需要在任务工作区逐步核对目标与实际内容。')
    }
    assertPermission()
    if (step.replanned && !options.requirePlannableRead) {
      const fingerprint = taskReadFingerprint(resolvedToolName, args)
      const alreadyRead = task.steps.slice(0, stepIndex).some((previous, index) => {
        if (previous.status !== 'completed' || previous.toolName !== resolvedToolName) return false
        try { return taskReadFingerprint(resolvedToolName, resolveArguments(previous, index)) === fingerprint }
        catch { return false }
      })
      if (alreadyRead || task.replanSeen?.includes(fingerprint)) {
        const reason = '替代步骤的实际参数重复了本任务已尝试的操作。'
        audit('error', 'InvalidArguments', reason)
        throw new TaskDuplicateRead(reason)
      }
    }
    if (!taskReadIsRetryable(tool.definition) && options.beforeDispatch) {
      await options.beforeDispatch()
      options.signal?.throwIfAborted()
      resolveArguments()
      decision = this.permissions.check(tool.definition, args)
      assertPermission()
    }
    const result = await this.tools.execute({
      id: `task-call-${crypto.randomUUID()}`,
      name: resolvedToolName,
      arguments: args,
    }, this.services, { confirmed: Boolean(step.confirmed), ...(options.signal ? { signal: options.signal } : {}) })
    if (tool.definition.risk === 'read_only') {
      options.signal?.throwIfAborted()
      resolveArguments()
      decision = this.permissions.check(tool.definition, args)
      assertPermission()
    }
    if (!result.success) {
      audit('error', result.error?.code, result.error?.message)
      if (result.error?.code === 'InvalidArguments') throw new TaskBusinessFailure(result.error.message)
      if (toolName === 'device.run') throw new TaskStepBlocked('uncertain', '未收到跨设备任务的可靠回执，请在「设备联动」查看。')
      throw new Error(result.error?.message ?? `任务 Tool 执行失败：${toolName}`)
    }
    try {
      verifyTaskToolOutcome(resolvedToolName, result.data, tool.definition.risk !== 'read_only')
    } catch (error) {
      audit('error', 'ExecutionFailed', error instanceof Error ? error.message : undefined)
      throw error
    }
    audit('success')
    if (resolvedToolName === 'device.run' || resolvedToolName === 'device.task_status') {
      return projectVerifiedDeviceReceipt(result.data as DeviceTaskReceipt | undefined)
    }
    return compactResult(result.data)
  }
}
