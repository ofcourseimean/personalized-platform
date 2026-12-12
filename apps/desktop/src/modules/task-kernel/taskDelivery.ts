import type { AgentTask } from '../../domain/models'

export function browserResultIndex(source?: string) {
  const match = /^\{\{steps\.(0|[1-9]\d?)\.browserResult\}\}$/u.exec(source ?? '')
  return match ? Number(match[1]) : undefined
}

export function taskDeliverySource(task: AgentTask, index = task.currentStep) {
  const step = task.steps[index]
  if (step?.action !== 'result.deliver') return
  const sourceIndex = browserResultIndex(step.source)
  if (sourceIndex === undefined || sourceIndex >= index) return
  const source = task.steps[sourceIndex]
  if (source?.action === 'browser.query' && source.status === 'completed' && !source.blocked && !source.dispatchPending) return source
}
