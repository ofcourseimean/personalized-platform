import type { AgentTaskCondition } from '../../domain/models'
import { taskResultAt, validTaskResultPath } from './taskReferences'
import { TaskArgumentError } from './taskOutcome'

export const taskConditionMaxChecks = 120

function equalityLiteral(value?: string) {
  let parsed: unknown
  try { parsed = typeof value === 'string' && value.length <= 200 ? JSON.parse(value) : undefined } catch { /* checked below */ }
  if (parsed !== null && typeof parsed !== 'string' && typeof parsed !== 'boolean' && (typeof parsed !== 'number' || !Number.isFinite(parsed))) {
    throw new TaskArgumentError('条件等于运算需要 JSON 文本、数字、布尔值或 null。')
  }
  return parsed
}

function boundedMs(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || Number(value) < 5000 || Number(value) > max) throw new TaskArgumentError('条件检查间隔或截止时间超出范围。')
  return Number(value)
}

export function normalizeTaskCondition(condition: AgentTaskCondition | undefined) {
  if (!condition || typeof condition.toolName !== 'string' || !condition.toolName.trim()
    || !condition.arguments || typeof condition.arguments !== 'object' || Array.isArray(condition.arguments)
    || JSON.stringify(condition.arguments).length > 20_000 || !['equals', 'empty', 'nonempty'].includes(condition.operator)
    || condition.path !== undefined && (typeof condition.path !== 'string' || !validTaskResultPath(condition.path))) {
    throw new TaskArgumentError('等待条件无效，请指定只读工具、参数和需要验证的结果。')
  }
  if (condition.operator === 'equals') equalityLiteral(condition.equals)
  return {
    toolName: condition.toolName.trim(), arguments: condition.arguments, path: condition.path,
    operator: condition.operator, ...(condition.operator === 'equals' ? { equals: condition.equals } : {}),
    intervalMs: boundedMs(condition.intervalMs, 30_000, 3_600_000),
    timeoutMs: boundedMs(condition.timeoutMs, 600_000, 86_400_000),
  }
}

export function taskConditionMet(condition: AgentTaskCondition, result: unknown) {
  const value = taskResultAt(result, condition.path)
  if (value === undefined || value === '[truncated]') return false
  if (condition.operator === 'equals') return value === equalityLiteral(condition.equals)
  if (value === null) return false
  const size = typeof value === 'string' || Array.isArray(value) ? value.length
    : typeof value === 'object' ? Object.keys(value).length : 1
  return condition.operator === 'empty' ? size === 0 : size > 0
}
