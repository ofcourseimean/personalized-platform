import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createPrivacyProtectedProvider } from '../../privacy'
import { TaskAccessDenied, TaskArgumentError, TaskDuplicateRead, TaskStepBlocked } from '../../task-kernel/taskOutcome'
import { TaskReferenceError } from '../../task-kernel/taskReferences'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { buildAgentContext } from '../agent/context'
import { AgentPermissionEngine, type AgentPermissionEnvironment } from '../agent/permission'
import { resolveAuthorizedTaskArguments, TaskActionConfirmationRequired } from '../agent/taskActionRegistry'
import { proposeReadSuffix, remainingReplans } from '../agent/taskReplan'
import { revisionWindow } from '../agent/taskRevision'
import { taskReadFingerprint } from '../agent/taskArguments'
import type { AgentToolDefinition } from '../agent/types'
import { TaskRun, taskAbortError, waitForTaskRead } from './taskRun'

function authority(environment: AgentPermissionEnvironment) {
  return JSON.stringify([environment.resourcePermissions, environment.modules, environment.computer,
    environment.access.activeWorkAllowed, [...environment.access.workIds], [...environment.access.chapterIds]])
}

export async function tryReplanningTask(run: TaskRun, index: number, tools: AgentToolDefinition[], readEnvironment: () => AgentPermissionEnvironment, cause: { receipt: true } | { error: unknown }) {
  const task = run.current()
  const error = 'error' in cause ? cause.error : undefined
  const receipt = 'receipt' in cause
  const remaining = remainingReplans(task, index, tools)
  // Even an interrupted review can never consume a recovery attempt.
  const attempts = (receipt ? task.receiptReviewCount : task.replanCount) ?? 0
  if (task.schedule || !(receipt ? remaining.receiptReviews : remaining.replans) || error instanceof TaskAccessDenied
    || error instanceof TaskStepBlocked || error instanceof TaskActionConfirmationRequired) return false
  const data = useLibraryStore.getState().data
  const config = data.companion.provider
  const trust = data.settings.trust
  if (config.providerId === 'mock' || !trust.externalAiProcessing) return false
  const permissions = new AgentPermissionEngine(readEnvironment)
  const authorized = authority(readEnvironment())
  const window = revisionWindow(task, index, tools, permissions)
  if (!window.editable.length || !window.candidates.length) return false

  const failed = task.steps[index]
  const seen = new Set(task.replanSeen)
  if ('error' in cause) {
    seen.add(taskReadFingerprint(failed.toolName!, failed.arguments))
    try {
      const resolved = resolveAuthorizedTaskArguments(failed.arguments, task, index, name => window.definitions.get(name), permissions)
      seen.add(taskReadFingerprint(failed.toolName!, resolved))
    } catch { /* A missing prior result is also eligible for a new plan. */ }
  }
  // On restart currentStep still points past the completed producer. The
  // absence of receiptReviewed permits another bounded, read-only review.
  await run.commit({
    currentStep: index, error: '正在核对后续步骤…',
    ...(receipt ? { receiptReviewCount: attempts + 1 } : { replanCount: attempts + 1, replanSeen: [...seen] }),
  })
  const checkAllowed = () => {
    if (run.current().steps !== task.steps) throw new Error('原任务已改变。')
    const live = useLibraryStore.getState().data
    assertExternalAiAllowed(config.providerId, live.settings.trust, 'companion')
    if (live.companion.provider !== config || live.settings.trust !== trust || authority(readEnvironment()) !== authorized) {
      throw new Error('模型、授权或隐私配置已变更。')
    }
  }
  const context = buildAgentContext(data, readEnvironment().access)
  try {
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(45_000)])
    const steps = await waitForTaskRead(() => proposeReadSuffix({
      task: run.current(), index, tools, signal, permissions,
      failure: 'receipt' in cause ? 'receipt' : error instanceof TaskReferenceError ? 'missing_reference' : error instanceof TaskDuplicateRead ? 'duplicate_read'
        : error instanceof TaskArgumentError ? 'invalid_arguments' : 'read_failed',
      context: { page: 'task-replan', companion: context.companion, localTime: context.localTime },
      provider: createPrivacyProtectedProvider(createCompanionProvider(config), {
        trust, destination: config.providerId, purpose: '调整任务步骤', assertAllowed: checkAllowed,
        requestReview: async () => false,
      }),
    }), signal)
    checkAllowed()
    const reviewed = receipt ? steps.map((step, i) => i === index - 1 ? { ...step, receiptReviewed: true } : step) : steps
    await run.commit({ steps: reviewed, currentStep: index, error: undefined })
    return true
  } catch {
    run.current()
    if ('receipt' in cause) {
      await run.commit({ status: 'paused', runId: undefined, error: '未能核实后续调整，已保留完成记录。请检查原计划后再决定是否继续。' })
      throw taskAbortError()
    }
    return false
  }
}
