import type { AgentTask, AgentTaskStep } from '../../../domain/models'
import type { AgentToolDefinition } from './types'

export function revisionWrite(tool: AgentToolDefinition) {
  if (tool.computer) return tool.name === 'file.copy' && tool.computer.capability === 'file_write' && !tool.computer.destructive
  return (tool.capability === 'create' || tool.capability === 'modify') &&
    (tool.risk === 'low' || tool.risk === 'medium') && ['todos', 'courses', 'calendar'].includes(tool.scope)
}

// The store copies the step at each checkpoint. Its original argument template
// stays in memory for this attempt. A restored task never inherits approval.
const approvals = new WeakMap<object, { binding: string; expires: number }>()

function binding(task: AgentTask, step: AgentTaskStep, args: unknown) {
  return JSON.stringify([task.id, task.goal, task.currentStep, step.id, step.toolName, args])
}

export function approveTaskRevision(task: AgentTask, args: unknown) {
  const step = task.steps[task.currentStep]
  if (!step?.arguments || !step.replanned || !step.confirmationRequired || task.status !== 'paused') return false
  approvals.set(step.arguments, { binding: binding(task, step, args), expires: Date.now() + 60_000 })
  return true
}

export function consumeTaskRevision(task: AgentTask, step: AgentTaskStep, args: unknown) {
  if (!step.arguments) return false
  const approval = approvals.get(step.arguments)
  approvals.delete(step.arguments)
  return step.confirmed && approval && approval.expires > Date.now() && approval.binding === binding(task, step, args)
}
