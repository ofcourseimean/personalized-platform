import { emitTo } from '@tauri-apps/api/event'
import type { AgentTaskStep } from '../../../domain/models'
import { TaskBusinessFailure, TaskStepBlocked } from '../../task-kernel/taskOutcome'
import { browserInterruptionMessages } from '../../browser-connection/taskInterruption'

/** Reuse the isolated read-only runner locally. Never serialize the answer into
 * task history, audit details, the replan prompt or a later step's arguments. */
export async function runBrowserStep(step: AgentTaskStep, signal: AbortSignal, assertAllowed: () => void, onVerifiedBrowserResult?: (result: { text: string; assertAuthority(): void }) => void) {
  if (!step.text?.trim()) throw new Error('缺少网页查询目标。')
  assertAllowed()
  const { sendRemoteCompanionTurn } = await import('../remoteCompanionTurn').catch(() => {
    throw new TaskBusinessFailure('暂时无法加载网页查询组件。请在任务工作区继续，必要时重启一隅。')
  })
  signal.throwIfAborted()
  assertAllowed()
  let collected = false
  const receipt = await sendRemoteCompanionTurn(step.text, {
    action: 'browser_query', signal, assertAllowed,
    requestPermission: async () => false, requestPrivacyReview: async () => false,
    ...(onVerifiedBrowserResult ? { onVerifiedBrowserResult: (result: Parameters<NonNullable<typeof onVerifiedBrowserResult>>[0]) => {
      onVerifiedBrowserResult(result)
      collected = true
    } } : {}),
  })
  signal.throwIfAborted()
  assertAllowed()
  if (receipt.browserInterruption === 'unknown_action') {
    throw new TaskStepBlocked('uncertain', browserInterruptionMessages.unknown_action)
  }
  if (receipt.phase !== 'completed') {
    // Task history can contain diagnostics but never page content or model prose.
    throw new TaskBusinessFailure(browserInterruptionMessages[receipt.browserInterruption ?? 'unverified'])
  }
  if (onVerifiedBrowserResult) {
    if (!collected) throw new Error('未取得本机可交接的网页核验结果。')
    return { verified: true, browserResult: 'local' as const }
  }
  await emitTo('companion-chat', 'companion:transient-message', {
    role: 'companion', content: receipt.answer,
  }).catch(() => undefined)
  return { verified: true }
}
