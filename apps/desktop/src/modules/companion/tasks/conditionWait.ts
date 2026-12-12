import type { AgentTaskStep } from '../../../domain/models'
import { normalizeTaskCondition, taskConditionMaxChecks, taskConditionMet } from '../../task-kernel/taskCondition'
import { TaskBusinessFailure } from '../../task-kernel/taskOutcome'
import type { TaskActionRegistry } from '../agent/taskActionRegistry'
import { TaskRun, taskAbortError, waitForTaskRead } from './taskRun'

export async function runConditionWait(run: TaskRun, step: AgentTaskStep, index: number, actions: TaskActionRegistry) {
  const condition = normalizeTaskCondition(step.condition)
  const now = Date.now()
  const deadline = step.conditionCheck?.deadline ?? now + condition.timeoutMs
  const attempts = step.conditionCheck?.attempts ?? 0
  if (!Number.isSafeInteger(deadline) || !Number.isSafeInteger(attempts) || attempts < 0 || attempts >= taskConditionMaxChecks || deadline <= now) {
    throw new TaskBusinessFailure('已达到条件等待的截止时间或检查次数，条件仍未核验。')
  }
  await run.step(index, { conditionCheck: { deadline, attempts: attempts + 1 } })
  const task = run.current()
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new TaskBusinessFailure('条件等待已到截止时间。')
  const signal = AbortSignal.any([run.signal, AbortSignal.timeout(Math.min(remaining, 15000))])
  const result = await waitForTaskRead(() => actions.execute(
    { ...step, toolName: condition.toolName, arguments: condition.arguments },
    task, index, { signal, requirePlannableRead: true },
  ), signal)
  run.current()
  if (Date.now() >= deadline) throw new TaskBusinessFailure('条件等待已到截止时间。')
  if (taskConditionMet(condition, result)) return result
  if (attempts + 1 >= taskConditionMaxChecks) throw new TaskBusinessFailure('已达到条件检查次数，条件仍未核验。')
  const waitUntil = Math.min(deadline, Date.now() + condition.intervalMs)
  await run.step(index, { status: 'pending', startedAt: undefined, waitUntil }, { status: 'queued', runId: undefined })
  throw taskAbortError()
}
