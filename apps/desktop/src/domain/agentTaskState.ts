import type { AgentTask, AgentTaskStep } from './models'

export const uncertainTaskStep = '这一步可能已经执行。请核对现场后结束本任务，避免重复操作。'

export function retainAgentTasks(tasks: AgentTask[]) {
  const isActive = (task: AgentTask) => !['completed', 'cancelled'].includes(task.status)
  const completed = new Set(tasks.filter(task => !isActive(task)).slice(-20))
  return tasks.filter(task => isActive(task) || completed.has(task))
}

export function interruptTaskStep(step: AgentTaskStep, legacy = false): AgentTaskStep {
  if (step.status !== 'running') return step
  const transferId = step.action === 'result.deliver' ? step.delivery?.transferId : undefined
  const uncertain = step.dispatchPending || legacy && ['tool.call', 'screen.record_start', 'screen.record_stop'].includes(step.action)
  return {
    ...step,
    status: 'pending',
    startedAt: undefined,
    confirmed: undefined,
    confirmationRequired: undefined,
    dispatchPending: undefined,
    ...(transferId ? { blocked: 'waiting' as const, remoteTaskId: transferId, error: '正在恢复原文件传输回执。' }
      : uncertain ? { blocked: 'uncertain' as const, error: uncertainTaskStep } : {}),
  }
}

export function restoreAgentTasks(tasks: AgentTask[] = []) {
  return retainAgentTasks(tasks.map((task) => {
    const interrupted = task.status === 'running' || task.status === 'preparing'
    const steps = task.steps.map(step => ({ ...interruptTaskStep(step, !task.runId), confirmed: undefined }))
    const current = steps[task.currentStep]
    const resumableCondition = current?.action === 'wait_until' && current.status === 'pending' && current.conditionCheck
      && !steps.some(step => step.blocked || step.dispatchPending)
    return {
      ...task,
      runId: undefined,
      ...(interrupted ? {
        status: resumableCondition ? 'queued' as const : 'paused' as const,
        error: resumableCondition ? undefined : current?.blocked ? current.error ?? uncertainTaskStep : '应用重新启动，任务已安全暂停',
      } : {}),
      steps,
    }
  }))
}
