import type { AgentTask, AgentTaskStep } from '../../../domain/models'
import { assertPriorTaskReferences, referenceText, visitTaskArguments } from '../../task-kernel/taskReferences'
import { browserResultIndex } from '../../task-kernel/taskDelivery'
import type { AgentPermissionEngine } from './permission'
import { resolveAuthorizedTaskArguments, taskReadCanPlan } from './taskActionRegistry'
import { taskReadFingerprint, validateTaskArgumentTemplate } from './taskArguments'
import { validateArguments } from './toolRegistry'
import type { AgentContextSnapshot, AgentModelProvider, AgentToolDefinition } from './types'

// More room only after real progress. A failing loop cannot earn extra proposals.
export function taskReplanLimit(task: AgentTask, index: number, tools: AgentToolDefinition[]) {
  const readable = new Set(tools.filter(taskReadCanPlan).map(tool => tool.name))
  const reads = task.steps.slice(0, index).filter(step => step.action === 'tool.call' && readable.has(step.toolName ?? '')
    && step.status === 'completed' && !step.blocked && !step.dispatchPending && step.result !== undefined)
  return Math.min(5, 2 + Math.floor(reads.length / 3))
}
const maxEditedSteps = 6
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
  failure: 'invalid_arguments' | 'missing_reference' | 'duplicate_read' | 'read_failed'
}

function availableResultPaths(result: unknown) {
  const permittedFields = ['id', 'key', 'periodKey', 'status', 'date', 'count', 'found', 'verified']
  const first = Array.isArray(result) ? result[0] : result
  if (!first || typeof first !== 'object') return []
  const pathPrefix = Array.isArray(result) ? '0.' : ''
  return permittedFields.filter(field => Object.hasOwn(first, field)).map(field => pathPrefix + field)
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
  if (!window.count || !candidates.length || task.schedule) throw new Error('当前任务没有可调整的只读后缀。')
  const lookup = (name: string) => window.definitions.get(name)
  const original = task.steps[index]
  const response = await provider.generate({
    context,
    tools: [proposalTool],
    messages: [
      { role: 'system', content: '为一隅当前任务提出有限只读后缀。只调用 task.replace_read_steps，保持原始目标。replaceCount 从失败位置起删除指定数量的未完成只读步骤，steps 为替代步骤。只能使用 candidates。步骤编号从零开始，依赖只能指向更早步骤，优先使用 {{steps.0.id}}。已完成步骤和不可修改的后续步骤由程序保留。上下文只提供引用字段和工具 schema。无法继续则交还。' },
      { role: 'user', content: JSON.stringify({
        goal: task.goal,
        failed: { index, tool: original.toolName, reason: input.failure },
        remaining: { replace: window.count, additions: maxEditedSteps, planSteps: 32, replans: Math.max(0, taskReplanLimit(task, index, tools) - (task.replanCount ?? 0)) },
        completed: task.steps.slice(0, index).flatMap((step, i) => step.status === 'completed' && !step.blocked && !step.dispatchPending
          ? [{ index: i, tool: step.toolName ?? step.action, fields: availableResultPaths(step.result),
            ...(task.artifacts.filter(artifact => artifact.stepId === step.id).length === 1 ? { artifact: 'artifact.path' } : {}) }] : []),
        pending: task.steps.slice(index).map(step => step.toolName ?? step.action),
        candidates: candidates.map(tool => ({ name: tool.name, description: tool.description, schema: tool.inputSchema })),
      }) },
    ],
  }, { signal })
  signal.throwIfAborted()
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
