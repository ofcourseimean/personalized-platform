import type { AgentTask, AgentTaskCondition, AgentTaskStep } from '../../../domain/models'
import { normalizeTaskCondition } from '../../task-kernel/taskCondition'
import { assertPriorTaskReferences, referenceText, visitTaskArguments } from '../../task-kernel/taskReferences'
import type { AgentPermissionEngine } from './permission'
import { resolveAuthorizedTaskArguments, taskReadCanPlan } from './taskActionRegistry'
import { taskReadFingerprint, validateTaskArgumentTemplate } from './taskArguments'
import { revisionWrite } from './taskRevisionConsent'
import { validateArguments } from './toolRegistry'
import type { AgentToolDefinition } from './types'

export const maxEditedSteps = 6
type Candidate = { toolName: string; title: string; arguments: Record<string, unknown>; condition?: Omit<AgentTaskCondition, 'toolName' | 'arguments'> }
export const revisionTool: AgentToolDefinition = {
  name: 'task.revise_steps',
  description: '依据本轮回执调整尚未完成的步骤。普通查询可带 condition 以等待条件。修订写入需用户单独确认。',
  capability: 'read', scope: 'none', risk: 'read_only',
  inputSchema: {
    type: 'object', properties: {
      replaceCount: { type: 'number', minimum: 1, maximum: maxEditedSteps },
      steps: { type: 'array', items: { type: 'object', properties: {
        title: { type: 'string', minLength: 1 }, toolName: { type: 'string', minLength: 1 },
        arguments: { type: 'object', additionalProperties: true },
        condition: { type: 'object', properties: {
          operator: { type: 'string', enum: ['equals', 'nonempty', 'empty'] },
          path: { type: 'string' }, equals: { type: 'string' },
          intervalMs: { type: 'number', minimum: 5000, maximum: 3600000 },
          timeoutMs: { type: 'number', minimum: 5000, maximum: 86400000 },
        }, additionalProperties: false, required: ['operator'] },
      }, additionalProperties: false, required: ['title', 'toolName', 'arguments'] } },
    }, required: ['replaceCount', 'steps'], additionalProperties: false,
  },
}

function permitted(tool: AgentToolDefinition, permissions: AgentPermissionEngine, args: unknown) {
  const decision = permissions.check(tool, args)
  return decision.allowed || (revisionWrite(tool) && decision.requiresConfirmation)
}

export function revisionWindow(task: AgentTask, index: number, tools: AgentToolDefinition[], permissions: AgentPermissionEngine) {
  const definitions = new Map(tools.map(tool => [tool.name, tool]))
  const editable: AgentToolDefinition[] = []
  if (!task.schedule && !task.steps.some(step => step.blocked || step.dispatchPending || step.action === 'screen.record_start')) {
    for (const step of task.steps.slice(index, index + maxEditedSteps)) {
      const tool = step.toolName && definitions.get(step.toolName)
      if (!tool || step.action !== 'tool.call' || step.confirmed || step.confirmationRequired || step.waitUntil
        || !(step.status === 'pending' || !editable.length && step.status === 'running' && taskReadCanPlan(tool))
        || !(taskReadCanPlan(tool) || revisionWrite(tool)) || !permitted(tool, permissions, step.arguments)) break
      editable.push(tool)
    }
  }
  const candidates = tools.filter(tool => {
    if (taskReadCanPlan(tool)) return editable.some(item => taskReadCanPlan(item) && item.scope === tool.scope) && permitted(tool, permissions, {})
    if (!revisionWrite(tool)) return false
    return editable.some(item => item.name === tool.name) ||
      (tool.capability === 'create' && editable.some(item => item.scope === tool.scope) && permitted(tool, permissions, {}))
  })
  return { editable, candidates, definitions }
}

// Only verified output references and literals from the goal or original
// operation are valid inputs. Never let a model supply a new filesystem target.
function checkWrite(task: AgentTask, tool: AgentToolDefinition, args: Record<string, unknown>, original?: AgentTaskStep) {
  if (tool.name === 'file.copy') {
    if (!original || typeof args.source !== 'string' || !/^\{\{steps\.\d+\.artifact\.path\}\}$/u.test(args.source)
      || typeof args.destination !== 'string' || !args.destination.trim() || args.destination !== original.arguments?.destination
      || args.destination.includes('{{')) throw Error('复制只能交接已有核验产物到原目标。')
    return
  }
  if (!original && (tool.capability !== 'create' || typeof args.title !== 'string' || !task.goal.includes(args.title))) {
    throw Error('新增写入必须来自本轮明确目标。')
  }
  for (const [key, value] of Object.entries(args)) {
    if (JSON.stringify(value) === JSON.stringify(original?.arguments?.[key])) continue
    if (typeof value === 'string' && (/^\{\{steps\.\d+\.(?:\d+\.)?(?:id|key|periodKey|title|date|dueDate|time)\}\}$/u.test(value)
      || value.trim().length > 0 && !value.includes('{{') && task.goal.includes(value))) continue
    throw Error('写入参数缺少原目标或前序证据。')
  }
}

export function revisedSteps(task: AgentTask, index: number, tools: AgentToolDefinition[], permissions: AgentPermissionEngine,
  raw: unknown, shift: (step: AgentTaskStep, first: number, last: number, delta: number) => AgentTaskStep) {
  const { editable, candidates, definitions } = revisionWindow(task, index, tools, permissions)
  const proposal = validateArguments(revisionTool, raw)
  const count = Number(proposal?.replaceCount)
  const requested = proposal?.steps as Candidate[] | undefined
  if (!Number.isSafeInteger(count) || count < 1 || count > editable.length || !requested?.length || requested.length > maxEditedSteps ||
    task.steps.length - count + requested.length > 32) throw Error('超出可调整范围。')
  const replaced = editable.slice(0, count)
  const originals = task.steps.slice(index, index + count).filter((_, offset) => revisionWrite(replaced[offset]))
  const replacements = requested.map((request): AgentTaskStep => {
    const item = request.toolName === 'file.copy' && request.arguments.destination === undefined
      ? { ...request, arguments: { ...request.arguments, destination: originals[0]?.arguments?.destination } } : request
    const tool = candidates.find(entry => entry.name === item.toolName)
    const title = item.title.trim()
    if (!tool || !title || title.length > 100 || JSON.stringify(item.arguments).length > 20000 ||
      !validateTaskArgumentTemplate(tool, item.arguments)) throw Error('提案工具或参数不符合要求。')
    const write = revisionWrite(tool)
    if (write) {
      if (item.condition || !replaced.some(old => old.scope === tool.scope)) throw Error('写入超出本次修改范围。')
      const original = originals[0]?.toolName === tool.name ? originals.shift() : undefined
      checkWrite(task, tool, item.arguments, original)
    } else if (!replaced.some(old => taskReadCanPlan(old) && old.scope === tool.scope)) throw Error('不能扩大读取范围。')
    const base = { id: 'task-step-' + crypto.randomUUID(), title, status: 'pending' as const, replanned: true }
    if (item.condition) return {
      ...base, action: 'wait_until', failurePolicy: 'stop',
      condition: normalizeTaskCondition({ ...item.condition, toolName: tool.name, arguments: item.arguments }),
    }
    return { ...base, action: 'tool.call', toolName: tool.name, arguments: item.arguments, failurePolicy: write ? 'ask' : 'replan' }
  })
  if (originals.length || replaced.some(tool => taskReadCanPlan(tool) && !replacements.some(step => {
    const source = definitions.get(step.toolName ?? step.condition!.toolName)!
    return taskReadCanPlan(source) && source.scope === tool.scope
  }))) throw Error('提案遗失原有查询或写入。')
  const tail = task.steps.slice(index + count).map(step => shift(step, index, index + count, replacements.length - count))
  const draft = { ...task, steps: [...task.steps.slice(0, index), ...replacements, ...tail] }
  const seen = new Set(task.replanSeen)
  for (const step of task.steps.slice(0, index)) {
    if (step.toolName) seen.add(taskReadFingerprint(step.toolName, step.arguments))
  }
  for (const step of tail) {
    const tool = step.toolName && definitions.get(step.toolName)
    if (tool && revisionWrite(tool)) seen.add(taskReadFingerprint(tool.name, step.arguments))
  }
  for (const [offset, step] of replacements.entries()) {
    const args = step.condition?.arguments ?? step.arguments!
    const at = index + offset
    const tool = definitions.get(step.toolName ?? step.condition!.toolName)!
    assertPriorTaskReferences(args, draft.steps, at)
    let deferred = false
    const checked = visitTaskArguments(args, reference => {
      if ((reference.index ?? at - 1) >= index) {
        deferred = true
        return referenceText(reference)
      }
      return resolveAuthorizedTaskArguments(referenceText(reference), draft, at, name => definitions.get(name), permissions)
    })
    if (!(deferred ? validateTaskArgumentTemplate(tool, checked) : validateArguments(tool, checked)) ||
      !permitted(tool, permissions, checked)) throw Error('提案未通过依赖或权限检查。')
    const fingerprints = [args, checked].map(value => taskReadFingerprint(tool.name, value))
    if (!step.condition && fingerprints.some(key => seen.has(key))) throw Error('提案重复了现有操作。')
    fingerprints.forEach(key => seen.add(key))
  }
  return draft.steps
}
