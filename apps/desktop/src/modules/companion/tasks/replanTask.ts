import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createPrivacyProtectedProvider } from '../../privacy'
import { TaskAccessDenied, TaskArgumentError, TaskDuplicateRead, TaskStepBlocked } from '../../task-kernel/taskOutcome'
import { TaskReferenceError } from '../../task-kernel/taskReferences'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { buildAgentContext } from '../agent/context'
import { AgentPermissionEngine, type AgentPermissionEnvironment } from '../agent/permission'
import { resolveAuthorizedTaskArguments, TaskActionConfirmationRequired } from '../agent/taskActionRegistry'
import { proposeReadSuffix, replanWindow, taskReplanLimit } from '../agent/taskReplan'
import { taskReadFingerprint } from '../agent/taskArguments'
import type { AgentToolDefinition } from '../agent/types'
import { TaskRun, waitForTaskRead } from './taskRun'

export async function tryReplanningTask(run: TaskRun, index: number, tools: AgentToolDefinition[], readEnvironment: () => AgentPermissionEnvironment, error: unknown) {
  const task = run.current()
  if (task.schedule || (task.replanCount ?? 0) >= taskReplanLimit(task, index, tools) || error instanceof TaskAccessDenied
    || error instanceof TaskStepBlocked || error instanceof TaskActionConfirmationRequired) return false
  const window = replanWindow(task, index, tools)
  if (!window.count) return false
  const data = useLibraryStore.getState().data
  const config = data.companion.provider
  const trust = data.settings.trust
  if (config.providerId === 'mock' || !trust.externalAiProcessing) return false
  const permissions = new AgentPermissionEngine(readEnvironment)
  if (!window.candidates.some(tool => permissions.check(tool, {}).allowed)) return false

  const failed = task.steps[index]
  const key = taskReadFingerprint(failed.toolName!, failed.arguments)
  const seen = new Set([...(task.replanSeen ?? []), key])
  try {
    const resolved = resolveAuthorizedTaskArguments(failed.arguments, task, index, name => window.definitions.get(name), permissions)
    seen.add(taskReadFingerprint(failed.toolName!, resolved))
  } catch { /* A missing prior result is also eligible for a new plan. */ }
  await run.commit({ replanCount: (task.replanCount ?? 0) + 1, replanSeen: [...seen], error: '正在调整剩余查询步骤…' })
  const checkAllowed = () => {
    run.current()
    const live = useLibraryStore.getState().data
    assertExternalAiAllowed(config.providerId, live.settings.trust, 'companion')
    if (live.companion.provider !== config || live.settings.trust !== trust) throw new Error('模型或隐私配置已变更。')
  }
  const context = buildAgentContext(data, readEnvironment().access)
  try {
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(45_000)])
    const steps = await waitForTaskRead(() => proposeReadSuffix({
      task: run.current(), index, tools, signal, permissions,
      failure: error instanceof TaskReferenceError ? 'missing_reference' : error instanceof TaskDuplicateRead ? 'duplicate_read'
        : error instanceof TaskArgumentError ? 'invalid_arguments' : 'read_failed',
      context: { page: 'task-replan', companion: context.companion, localTime: context.localTime },
      provider: createPrivacyProtectedProvider(createCompanionProvider(config), {
        trust, destination: config.providerId, purpose: '调整任务步骤', assertAllowed: checkAllowed,
        requestReview: async () => false,
      }),
    }), signal)
    checkAllowed()
    await run.commit({ steps, currentStep: index, error: undefined })
    return true
  } catch {
    run.current()
    return false
  }
}
