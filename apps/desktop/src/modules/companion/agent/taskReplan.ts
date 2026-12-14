import type { AgentTask, AgentTaskStep } from '../../../domain/models'
import { assertPriorTaskReferences, referenceText, visitTaskArguments } from '../../task-kernel/taskReferences'
import { browserResultIndex } from '../../task-kernel/taskDelivery'
import type { AgentPermissionEngine } from './permission'
import { resolveAuthorizedTaskArguments, taskReadCanPlan } from './taskActionRegistry'
import { taskReadFingerprint, validateTaskArgumentTemplate } from './taskArguments'
import { validateArguments } from './toolRegistry'
import { maxEditedSteps, revisedSteps, revisionTool, revisionWindow } from './taskRevision'
import { revisionWrite } from './taskRevisionConsent'
import type { AgentContextSnapshot, AgentModelProvider, AgentToolDefinition } from './types'

// More room only after real progress. A failing loop cannot earn extra proposals.
export function taskReplanLimit(task: AgentTask, index: number, tools: AgentToolDefinition[]) {
  const readable = new Set(tools.filter(taskReadCanPlan).map(tool => tool.name))
  const reads = task.steps.slice(0, index).filter(step => step.action === 'tool.call' && readable.has(step.toolName ?? '')
    && step.status === 'completed' && !step.blocked && !step.dispatchPending && step.result !== undefined)
  return Math.min(5, 2 + Math.floor(reads.length / 3))
}
// Preserve the original total ceiling. Reviews may use at most three of
// five requests, leaving at least two chances for actual failure recovery.
export function remainingReplans(task: AgentTask, index: number, tools: AgentToolDefinition[]) {
  const limit = taskReplanLimit(task, index, tools)
  const reviews = task.receiptReviewCount ?? 0
  const recoveries = task.replanCount ?? 0
  const total = 5 - reviews - recoveries
  return {
    receiptReviews: Math.max(0, Math.min(limit - reviews, 3 - reviews, total)),
    replans: Math.max(0, Math.min(limit - recoveries, total)),
  }
}

const proposalTool: AgentToolDefinition = {
  name: 'task.replace_read_steps',
  description: '在失败位置替换有限个未完成只读步骤。已经完成的步骤和其他原始步骤保持不变。',
  capability: 'read', scope: 'none', risk: 'read_only',
  inputSchema: {
    type: 'object',
    properties: {
      replaceCount: { type: 'number', minimum: 1, maximum: maxEditedSteps },
      steps: { type: 'array', items: {
        type: 'object', properties: {
          title: { type: 'string', minLength: 1 }, toolName: { type: 'string', minLength: 1 },
          arguments: { type: 'object', additionalProperties: true },
        }, required: ['title', 'toolName', 'arguments'], additionalProperties: false,
      } },
    },
    required: ['replaceCount', 'steps'], additionalProperties: false,
  },
}

export function replanWindow(task: AgentTask, index: number, tools: AgentToolDefinition[]) {
  const definitions = new Map(tools.map(tool => [tool.name, tool]))
  const scopes = new Set<AgentToolDefinition['scope']>()
  let count = 0
  for (const step of task.steps.slice(index, index + maxEditedSteps)) {
    const definition = step.toolName && definitions.get(step.toolName)
    if (!definition || !taskReadCanPlan(definition) || step.action !== 'tool.call' || step.dispatchPending || step.blocked
      || step.confirmed || step.confirmationRequired || step.waitUntil || step.status === 'running' && count > 0
      || (step.status !== 'running' && step.status !== 'pending')) break
    scopes.add(definition.scope)
    count++
  }
  return { count, candidates: tools.filter(tool => scopes.has(tool.scope) && taskReadCanPlan(tool)), definitions }
}

interface ReplanInput {
  task: AgentTask
  index: number
  tools: AgentToolDefinition[]
  permissions: AgentPermissionEngine
  provider: AgentModelProvider
  context: AgentContextSnapshot
  signal: AbortSignal
  failure: 'invalid_arguments' | 'missing_reference' | 'duplicate_read' | 'read_failed' | 'receipt'
}

function availableResultPaths(result: unknown) {
  const permittedFields = ['id', 'key', 'periodKey', 'title', 'status', 'date', 'dueDate', 'time', 'count', 'found', 'verified']
  const first = Array.isArray(result) ? result[0] : result
  if (!first || typeof first !== 'object') return []
  const pathPrefix = Array.isArray(result) ? '0.' : ''
  return permittedFields.filter(field => Object.hasOwn(first, field)).map(field => pathPrefix + field)
}

function receiptFacts(result: unknown) {
  if (Array.isArray(result)) return { observedItems: result.length, empty: result.length === 0 }
  if (!result || typeof result !== 'object') return {}
  return Object.fromEntries(Object.entries(result).filter(([key, value]) =>
    (key === 'count' && Number.isSafeInteger(value)) ||
    (['found', 'verified', 'complete'].includes(key) && typeof value === 'boolean')))
}

function shiftTaskStep(step: AgentTaskStep, first: number, last: number, delta: number) {
  if (step.action === 'result.deliver') {
    const source = browserResultIndex(step.source)
    if (source === undefined || source >= first && source < last) throw new Error('此次调整会改变原有交接的结果来源。')
    return source >= last ? { ...step, source: `{{steps.${source + delta}.browserResult}}` } : step
  }
  if (step.action !== 'tool.call' && step.action !== 'wait_until') return step
  const args = visitTaskArguments(step.condition?.arguments ?? step.arguments, reference => {
    if (reference.index === undefined || (reference.index >= first && reference.index < last)) {
      throw new Error('此次调整会改变原有步骤依赖的结果，请手动核对。')
    }
    return referenceText(reference.index >= last ? { ...reference, index: reference.index + delta } : reference)
  }) as Record<string, unknown> | undefined
  return step.condition ? { ...step, condition: { ...step.condition, arguments: args! } } : { ...step, arguments: args }
}

export async function proposeReadSuffix(input: ReplanInput): Promise<AgentTaskStep[]> {
  const { task, index, tools, permissions, provider, context, signal } = input
  const window = replanWindow(task, index, tools)
  const candidates = window.candidates.filter(tool => permissions.check(tool, {}).allowed)
  const revision = revisionWindow(task, index, tools, permissions)
  if (!revision.editable.length || !revision.candidates.length || (input.failure !== 'receipt' && !candidates.length)) {
    throw new Error('当前任务没有可调整的后续步骤。')
  }
  const lookup = (name: string) => window.definitions.get(name)
  const original = task.steps[index]
  const completed = task.steps.slice(0, index).flatMap((step, i) => {
    if (step.status !== 'completed' || step.blocked || step.dispatchPending
      || !['tool.call', 'wait_until', 'screen.record_stop'].includes(step.action)) return []
    const artifact = task.artifacts.filter(item => item.stepId === step.id).length === 1
    if (step.result === undefined && !artifact) return []
    // Recheck the producer and its dependencies before sharing even counts
    // or field names. A resumed task may have lost access since completion.
    const reference = step.result === undefined ? 'artifact.path' : undefined
    resolveAuthorizedTaskArguments(referenceText({ index: i, path: reference }), task, index, lookup, permissions)
    return [{ index: i, tool: step.toolName ?? step.condition?.toolName ?? step.action,
      fields: availableResultPaths(step.result), ...receiptFacts(step.result), ...(artifact ? { artifact: 'artifact.path' } : {}) }]
  })
  const response = await provider.generate({
    context,
    tools: [...(candidates.length ? [proposalTool] : []), revisionTool],
    messages: [
      { role: 'system', content: '按当前任务目标和回执调整尚未执行的步骤。reason=receipt 表示前序步骤成功，原计划可用时只回复 keep。空列表不能当作已找到对象。仅改连续只读查询可调用 task.replace_read_steps 使用 candidates。跨步骤或等待用 task.revise_steps 使用 revision.candidates，replaceCount 从 index 开始，保留原查询范围及原写入工具和顺序。查询步骤可附 condition 等待结果（例如 operator=nonempty），不要重复查询。写入参数仅可来自原目标原文或已有核验引用，每步由用户独立审阅。file.copy 只填 source 为 {{steps.0.artifact.path}}，destination 由本机沿用原目标。编号从零开始，只引用更早步骤，如 {{steps.0.0.id}}。不可改变后续保留步骤的引用，不能自行授权。' },
      { role: 'user', content: JSON.stringify({
        goal: task.goal,
        failed: { index, tool: original.toolName, reason: input.failure },
        remaining: { replace: window.count, additions: maxEditedSteps, planSteps: 32,
          ...remainingReplans(task, index, tools) },
        revision: { replace: revision.editable.length, candidates: revision.candidates.map(tool => ({
          name: tool.name, description: tool.description, schema: tool.inputSchema, requiresReview: revisionWrite(tool),
        })) },
        completed,
        pending: task.steps.slice(index).map(step => step.toolName ?? step.action),
        candidates: candidates.map(tool => ({ name: tool.name, description: tool.description, schema: tool.inputSchema })),
      }) },
    ],
  }, { signal })
  signal.throwIfAborted()
  if (input.failure === 'receipt' && response.type === 'text' && response.text.trim() === 'keep') return task.steps
  if (response.type === 'tool_call' && response.call.name === revisionTool.name) {
    return revisedSteps(task, index, tools, permissions, response.call.arguments, shiftTaskStep)
  }
  const args = response.type === 'tool_call' && response.call.name === proposalTool.name
    ? validateArguments(proposalTool, response.call.arguments) : undefined
  const count = Number(args?.replaceCount)
  const proposed = args?.steps as { title: string; toolName: string; arguments: Record<string, unknown> }[] | undefined
  if (!Number.isSafeInteger(count) || count < 1 || count > window.count || !proposed?.length || proposed.length > maxEditedSteps
    || task.steps.length - count + proposed.length > 32) throw new Error('替代步骤超出了本轮预算。')
  const replacedScopes = new Set(task.steps.slice(index,index+count).map(step=>lookup(step.toolName!)?.scope))
  const replacement = proposed.map((step, offset): AgentTaskStep => {
    const tool = candidates.find(item => item.name === step.toolName)
    const title = step.title.trim()
    if (!tool || !replacedScopes.has(tool.scope) || !title || title.length > 100 || JSON.stringify(step.arguments).length > 20_000
      || !validateTaskArgumentTemplate(tool, step.arguments)) throw new Error('替代步骤的工具或参数不符合要求。')
    return {
      id: offset === 0 ? original.id : `task-step-${crypto.randomUUID()}`,
      title, action: 'tool.call', status: 'pending', failurePolicy: 'replan', replanned: true, toolName: tool.name, arguments: step.arguments,
    }
  })
  const last = index + count
  const tail = task.steps.slice(last).map(step => shiftTaskStep(step, index, last, replacement.length - count))
  const steps = [...task.steps.slice(0, index), ...replacement, ...tail]
  const draft = { ...task, steps }
  const seen = new Set(task.replanSeen)
  seen.add(taskReadFingerprint(original.toolName!, original.arguments))
  try { seen.add(taskReadFingerprint(original.toolName!, resolveAuthorizedTaskArguments(original.arguments, task, index, lookup, permissions))) } catch { /* Original references may be the failure. */ }
  for (const step of task.steps.slice(0, index)) {
    if (step.status === 'completed' && step.toolName) seen.add(taskReadFingerprint(step.toolName, step.arguments))
  }
  for (const [offset, step] of replacement.entries()) {
    const at = index + offset
    const tool = lookup(step.toolName!)!
    assertPriorTaskReferences(step.arguments, steps, at)
    let waitingForResult = false
    const checked = visitTaskArguments(step.arguments, reference => {
      if ((reference.index ?? at - 1) >= index) {
        waitingForResult = true
        return referenceText(reference)
      }
      return resolveAuthorizedTaskArguments(referenceText(reference), draft, at, lookup, permissions)
    })
    const valid = waitingForResult ? validateTaskArgumentTemplate(tool, checked) : validateArguments(tool, checked)
    const permissionArgs = waitingForResult && typeof checked === 'object' && checked !== null
      ? Object.fromEntries(Object.entries(checked).filter(([, value]) => !/\{\{[^{}]+\}\}/u.test(JSON.stringify(value) ?? '')))
      : checked
    if (!valid || !permissions.check(tool, permissionArgs).allowed) throw new Error('替代步骤未通过参数或当前权限检查。')
    const fingerprints = [taskReadFingerprint(tool.name, step.arguments), taskReadFingerprint(tool.name, checked)]
    if (fingerprints.some(key => seen.has(key))) throw new Error('替代步骤重复了已尝试或新提议的查询。')
    for (const key of fingerprints) seen.add(key)
  }
  return steps
}
