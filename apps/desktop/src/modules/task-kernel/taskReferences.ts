import type { AgentTask, AgentTaskStep } from '../../domain/models'

interface TaskReference { index?: number; path?: string }
const segment = /^(?!__proto__$|prototype$|constructor$)(?:[a-zA-Z_][a-zA-Z\d_-]*|\d+)$/u
const placeholder = /\{\{([^{}]+)\}\}/gu

export class TaskReferenceError extends Error {}

export function validTaskResultPath(path: string) {
  return path.length <= 160 && path.split('.').every(part => segment.test(part)) && path.split('.').length <= 8
}

export function taskResultAt(value: unknown, path?: string) {
  if (!path) return value
  if (!validTaskResultPath(path)) return undefined
  return path.split('.').reduce<unknown>((current, part) => {
    if (Array.isArray(current)) return /^\d+$/u.test(part) ? current[Number(part)] : undefined
    if (current && typeof current === 'object' && Object.hasOwn(current, part)) return (current as Record<string, unknown>)[part]
    return undefined
  }, value)
}

function parseReference(raw: string): TaskReference {
  const match = /^(last|steps\.(\d+))(?:\.(.+))?$/u.exec(raw.trim())
  if (!match || match[3] && !validTaskResultPath(match[3])) throw new TaskReferenceError('任务引用格式无效。')
  return { index: match[2] === undefined ? undefined : Number(match[2]), path: match[3] }
}

export function visitTaskArguments(value: unknown, replace: (reference: TaskReference, exact: boolean) => unknown): unknown {
  if (typeof value === 'string') {
    const exact = /^\{\{([^{}]+)\}\}$/u.exec(value.trim())
    if (exact) return replace(parseReference(exact[1]), true)
    return value.replace(placeholder, (_, raw: string) => {
      const resolved = replace(parseReference(raw), false)
      return typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
    })
  }
  if (Array.isArray(value)) return value.map(item => visitTaskArguments(item, replace))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visitTaskArguments(item, replace)]))
  }
  return value
}

export function referenceText(reference: TaskReference) {
  return `{{${reference.index === undefined ? 'last' : `steps.${reference.index}`}${reference.path ? '.' + reference.path : ''}}}`
}

function canSupplyReference(step: AgentTaskStep) {
  return ['tool.call', 'wait_until', 'screen.record_stop'].includes(step.action)
}

export function assertPriorTaskReferences(value: unknown, steps: AgentTaskStep[], index: number) {
  visitTaskArguments(value, reference => {
    const source = reference.index === undefined ? steps.slice(0, index).findLast(canSupplyReference) : steps[reference.index]
    if ((reference.index !== undefined && reference.index >= index) || !source || !canSupplyReference(source)) {
      throw new TaskReferenceError('任务只能引用本步之前可提供结果的步骤。')
    }
    return referenceText(reference)
  })
}

export function resolveTaskArguments(value: unknown, task: AgentTask, index: number, checkSource?: (step: AgentTaskStep, index: number) => void): unknown {
  return visitTaskArguments(value, reference => {
    const sourceIndex = reference.index ?? task.steps.findLastIndex((step, current) => current < index && canSupplyReference(step)
      && step.status === 'completed' && !step.blocked && !step.dispatchPending && (step.result !== undefined || task.artifacts.some(item => item.stepId === step.id)))
    const source = task.steps[sourceIndex]
    if (!source || sourceIndex >= index || source.status !== 'completed' || source.blocked || source.dispatchPending || !canSupplyReference(source)) {
      throw new TaskReferenceError('任务引用还没有已核验的前序结果。')
    }
    checkSource?.(source, sourceIndex)
    if (reference.path === 'artifact.path') {
      const artifacts = task.artifacts.filter(item => item.stepId === source.id)
      if (artifacts.length === 1 && typeof artifacts[0].path === 'string' && artifacts[0].path.trim()) return artifacts[0].path
      throw new TaskReferenceError('前序步骤没有唯一的已核验产物。')
    }
    const resolved = taskResultAt(source.result, reference.path)
    if (resolved === undefined || resolved === '[truncated]') throw new TaskReferenceError('任务引用的字段不存在或已截断。')
    return resolved
  })
}
